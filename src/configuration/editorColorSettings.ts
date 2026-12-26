import { applyEdits, getNodeValue, modify, parseTree, type Node, type ParseError } from "jsonc-parser";
import { isDeepStrictEqual } from "node:util";
import { editorColorRules, type EditorColorRules } from "./editorColorRules";
import { previewPalette } from "../views/previewColors";

export const syncSetting = "cInsight.editor.syncPreviewColors";
export const semanticKey = "editor.semanticTokenColorCustomizations";
export const syntaxKey = "editor.tokenColorCustomizations";
// VS Code adds the matching theme's TextMate rules to the ordinary rule
// array. Replacing the ordinary array would hide inherited user rules.
const wildcard = "[*]";

type Settings = Record<string, unknown>;
export interface ColorBackup {
  semantic: Record<string, { original?: unknown; applied?: unknown }>;
  /** Excludes dormant selectors tracked only to detect subsequent manual edits. */
  managedSemantic?: number;
  syntax: EditorColorRules["syntax"];
  exceptions: string[];
  created: string[];
}

export function managedSemanticCount(backup: ColorBackup): number {
  // Older journals did not distinguish an explicitly managed rule equal to
  // the original. Count only provable overrides until the next sync.
  return backup.managedSemantic ?? Object.values(backup.semantic)
    .filter(entry => !isDeepStrictEqual(entry.original, entry.applied)).length;
}

function object(value: unknown): Settings {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalidSettings");
  return value as Settings;
}

function readSettings(text: string, workspaceFile: boolean): Settings {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
  if (errors.length || (tree && tree.type !== "object")) throw Error("invalidSettings");
  function checkKeys(node: Node) {
    const keys = new Set<string>();
    for (const child of node.children ?? []) {
      if (child.type === "property") {
        const name = child.children![0].value;
        if (keys.has(name)) throw Error("invalidSettings");
        keys.add(name);
      }
      checkKeys(child);
    }
  }
  if (!tree) return {};
  checkKeys(tree);
  const data = getNodeValue(tree);
  // Normalize jsonc-parser's null-prototype records for comparison with Memento.
  return JSON.parse(JSON.stringify(object(workspaceFile ? data.settings : data)));
}

/** Check for direct workspace overrides without touching their values. */
export function shadowedUserRules(desired: EditorColorRules, semantic: unknown, syntax: unknown): boolean {
  const rules = (semantic as { rules?: Settings } | undefined)?.rules;
  const localSyntax = (syntax as { textMateRules?: unknown } | undefined)?.textMateRules;
  return (desired.syntax.length > 0 && Array.isArray(localSyntax)) ||
    (!!rules && Object.keys(desired.semantic).some(key => Object.hasOwn(rules, key) && !isDeepStrictEqual(rules[key], desired.semantic[key])));
}

/** Build one guarded edit without materializing settings from another layer.
 * User rules use the ordinary array, so a workspace can still add [*] rules. */
export function editColorSettings(
  source: string, workspaceFile: boolean, desired: EditorColorRules | undefined, previous?: ColorBackup,
  switchValue?: boolean, inheritedWildcard = false, user = false,
) {
  if (user && (workspaceFile || switchValue !== undefined)) throw Error("target");
  const settings = readSettings(source, workspaceFile);
  const semantic = object(settings[semanticKey]);
  const rules = object(semantic.rules);
  const syntax = object(settings[syntaxKey]);
  const theme = user ? syntax : object(syntax[wildcard]);
  const array = theme.textMateRules;
  if (array !== undefined && !Array.isArray(array)) throw Error("invalidSettings");
  const existing: unknown[] = array ?? [];
  const exceptions = new Set(previous?.exceptions);
  const created = new Set(previous?.created);
  const backup: ColorBackup = { semantic: {}, syntax: [], exceptions: [], created: [] };
  const next = { ...rules };
  // Record dormant selectors too: a user can add a rule in theme mode
  // before selecting a fixed palette for the first time.
  const baseline = previous?.semantic ?? (desired && editorColorRules(previewPalette("fixed-dark", {})).semantic);
  for (const key of new Set([...Object.keys(baseline ?? {}), ...Object.keys(desired?.semantic ?? {})])) {
    const old = previous?.semantic[key];
    if (old && !isDeepStrictEqual(old.applied, rules[key])) exceptions.add(key);
    if (exceptions.has(key)) continue;
    const original = old ? old.original : rules[key];
    const value = desired?.semantic[key];
    if (value === undefined && original === undefined) delete next[key];
    else next[key] = value === undefined ? original : value;
    backup.semantic[key] = { original, applied: next[key] };
  }

  backup.managedSemantic = Object.keys(desired?.semantic ?? {}).filter(key => Object.hasOwn(backup.semantic, key)).length;
  const removed: number[] = [];
  const replacements = new Map<number, unknown>();
  const added: unknown[] = [];
  const wanted = new Map(desired?.syntax.map(rule => [rule.name, rule]));
  for (const old of previous?.syntax ?? []) {
    const matches = existing.flatMap((rule, index) => (rule as { name?: string } | null)?.name === old.name ? [index] : []);
    const index = matches[0];
    if (matches.length !== 1 || !isDeepStrictEqual(existing[index], old)) {
      exceptions.add(old.name);
      continue;
    }
    const replacement = wanted.get(old.name);
    if (!replacement) removed.push(index);
    else {
      if (!isDeepStrictEqual(old, replacement)) replacements.set(index, replacement);
      backup.syntax.push(replacement);
      wanted.delete(old.name);
    }
  }
  for (const rule of wanted.values()) {
    if (existing.some(item => (item as { name?: string } | null)?.name === rule.name)) exceptions.add(rule.name);
    if (!exceptions.has(rule.name)) {
      added.push(rule);
      backup.syntax.push(rule);
    }
  }
  if (inheritedWildcard && array === undefined && added.length) throw Error("inheritedWildcard");

  let text = source;
  const prefix = workspaceFile ? ["settings"] : [];
  const indentation = source.match(/\n([ \t]+)"/)?.[1] ?? "  ";
  const formattingOptions = {
    insertSpaces: !indentation.includes("\t"), tabSize: indentation.length, eol: source.includes("\r\n") ? "\r\n" : "\n",
  };
  const put = (path: (string | number)[], value: unknown) => {
    text = applyEdits(text, modify(text, [...prefix, ...path], value, { formattingOptions }));
  };
  if (switchValue !== undefined && switchValue !== settings[syncSetting]) put([syncSetting], switchValue);

  // Remove a now-empty container only if sync created it. Never delete
  // existing empty objects, unrelated selectors, or theme-specific options.
  function prune(path: string[], parents: Settings[]) {
    let count = path.length;
    while (count > 0 && created.has(path[count - 1])) {
      created.delete(path[count - 1]);
      count--;
      if (Object.keys(parents[count]).length > 1) break;
    }
    put(path.slice(0, count + 1), undefined);
  }
  function remember(path: string[], parents: Settings[]) {
    path.forEach((key, i) => { if (parents[i][key] === undefined) created.add(key); });
  }

  const semanticPath = [semanticKey, "rules"];
  if (!isDeepStrictEqual(rules, next)) {
    if (!Object.keys(next).length && created.has("rules")) prune(semanticPath, [settings, semantic]);
    else if (!Object.keys(rules).length) {
      remember(semanticPath, [settings, semantic]);
      put(semanticPath, next);
    } else {
      for (const key of Object.keys(backup.semantic)) {
        if (!isDeepStrictEqual(next[key], rules[key])) put([...semanticPath, key], next[key]);
      }
    }
  }
  const syntaxPath = user ? [syntaxKey, "textMateRules"] : [syntaxKey, wildcard, "textMateRules"];
  const syntaxParents = user ? [settings, syntax] : [settings, syntax, theme];
  if (removed.length || replacements.size || added.length) {
    if (existing.length === removed.length && !added.length && created.has("textMateRules")) {
      prune(syntaxPath, syntaxParents);
    } else if (!existing.length) {
      remember(syntaxPath, syntaxParents);
      put(syntaxPath, added);
    } else {
      for (const [index, rule] of replacements) put([...syntaxPath, index], rule);
      for (const index of removed.sort((a, b) => b - a)) put([...syntaxPath, index], undefined);
      for (const rule of added) put([...syntaxPath, -1], rule);
    }
  }
  backup.created = [...created];
  backup.exceptions = [...exceptions];
  if (text !== source) {
    const result = readSettings(text, workspaceFile);
    const section = object(result[syntaxKey]);
    const actual = (user ? section : object(section[wildcard])).textMateRules ?? [];
    const expected = existing.flatMap((rule, i) => removed.includes(i) ? [] : [replacements.get(i) ?? rule]).concat(added);
    if (!isDeepStrictEqual(object(object(result[semanticKey]).rules), next) || !isDeepStrictEqual(actual, expected)) {
      throw Error("invalidSettings");
    }
  }
  return { text, backup };
}
