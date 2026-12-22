import { createHash } from "node:crypto";
import type { CompletionContext } from "./completion";
import * as path from "node:path";
import { Parser, Language, Edit, type Node, type Tree } from "web-tree-sitter";
import { SymbolFact, UseFact } from "./model";
import type { IndexedFile, IndexedOccurrence, IndexedScope, IndexedSymbol, SourceRange } from "./model";

const names = new Set(["identifier", "field_identifier", "type_identifier", "namespace_identifier", "operator_name", "destructor_name"]);
const tags: Record<string, number> = { struct_specifier: 23, union_specifier: 23, class_specifier: 5, enum_specifier: 10 };
const declarations = new Set(["declaration", "field_declaration", "type_definition", "parameter_declaration", "optional_parameter_declaration", "alias_declaration"]);
const rangeOf = (node: Node): SourceRange => ({ start: { line: node.startPosition.row, character: node.startPosition.column }, end: { line: node.endPosition.row, character: node.endPosition.column } });

function declaratorName(node: Node | null): Node | undefined {
  if (!node) return undefined;
  if (names.has(node.type)) return node;
  if (node.type === "qualified_identifier") return declaratorName(node.childForFieldName("name"));
  return declaratorName(node.childForFieldName("declarator")) ??
    (node.type === "parenthesized_declarator" || node.type === "reference_declarator"
      ? declaratorName(node.namedChildren.at(-1) ?? null) : undefined);
}
function callableForm(name: Node, declaration: Node): "function" | "pointer" | undefined {
  let pointer = false;
  for (let node = name.parent; node && node.id !== declaration.id; node = node.parent) {
    if (node.type === "pointer_declarator") pointer = true;
    if (node.type === "reference_declarator") return;
    if (node.type === "function_declarator") return pointer ? "pointer" : "function";
  }
  return undefined;
}

function callbackAlias(type: Node | null): boolean {
  const fn = type?.childForFieldName("declarator");
  return fn?.type === "abstract_function_declarator" &&
    fn.childForFieldName("declarator")?.namedChildren[0]?.type === "abstract_pointer_declarator";
}

function expressionFacts(expression: Node): number {
  let parent = expression.parent;
  if (parent?.type === "call_expression") return 0; // Already stored in occurrence.call
  // Parentheses preserve the assignment target; a dereference changes it.
  let dereferenced = false;
  while (parent?.type === "parenthesized_expression" ||
    (parent?.type === "pointer_expression" && parent.childForFieldName("operator")?.text === "*")) {
    if (parent.type === "pointer_expression") dereferenced = true;
    expression = parent;
    parent = expression.parent;
  }
  if (parent?.type === "call_expression" && parent.childForFieldName("function")?.id === expression.id) return UseFact.WrappedCallee;
  if (dereferenced) return 0;
  if (parent?.type === "assignment_expression" && parent.childForFieldName("left")?.id === expression.id ||
      parent?.type === "update_expression" && parent.childForFieldName("argument")?.id === expression.id) return UseFact.Modification;
  return 0;
}
// The pointer closest to the name qualifies the pointer itself. A const
// pointee is not evidence that the variable cannot be reassigned.
function isReadonly(name: Node, declaration: Node): boolean {
  const qualified = (node: Node, keyword: string) =>
    node.namedChildren.some(child => child?.type === "type_qualifier" && child.text === keyword);
  if (qualified(declaration, "constexpr")) return true;
  for (let part = name.parent; part && part.id !== declaration.id; part = part.parent) {
    if (part.type === "pointer_declarator") return qualified(part, "const");
  }
  return qualified(declaration, "const");
}

function typeName(node: Node | null): string | undefined {
  if (!node) return undefined;
  if (tags[node.type]) return node.childForFieldName("name")?.text ?? `@anonymous:${node.startIndex}`;
  return node.text.replace(/\b(?:const|volatile|struct|class|union|enum|typename)\b/g, "").replace(/[&*]/g, "").trim() || undefined;
}
function memberChain(node: Node | null): string[] | undefined {
  // Both grammars label the indexed expression "argument". The index itself
  // is visited separately and must not participate in the field's owner chain.
  while (node?.type === "subscript_expression") node = node.childForFieldName("argument");
  if (!node) return undefined;
  if (node.type === "identifier" || node.type === "this") return [node.text];
  if (node.type === "parenthesized_expression" || node.type === "pointer_expression") return memberChain(node.namedChildren.at(-1) ?? null);
  if (node.type === "field_expression") {
    const base = memberChain(node.childForFieldName("argument"));
    const field = node.childForFieldName("field");
    return base && field ? [...base, field.text] : undefined;
  }
  return undefined;
}

function initializerPath(designator: Node): string[] {
  const fields: string[] = [];
  for (let current = designator.parent; current; current = current.parent) {
    if (current.type === "initializer_pair") {
      const prefix: string[] = [];
      for (const part of current.childrenForFieldName("designator")) {
        if (part.id === designator.id) break;
        if (part.type === "field_designator") {
          const name = part.namedChildren.find(child => child.type === "field_identifier");
          if (!name) return [];
          prefix.push(name.text);
        }
      }
      fields.unshift(...prefix);
    } else if (current.type === "init_declarator" || current.type === "compound_literal_expression") {
      const declaration = current.type === "init_declarator" ? current.parent : current;
      const base = typeName(declaration?.childForFieldName("type") ?? null);
      return base ? [base, ...fields] : [];
    } else if (current.type !== "initializer_list") break;
  }
  return [];
}

/** Parser trees are bounded and never retained for every indexed file. */
export class BuiltinParser {
  private readonly parsers = new Map<string, Parser>();
  private readonly recent = new Map<string, { tree: Tree; text: string; language: IndexedFile["language"]; hash: string }>();

  async initialize(assets: string): Promise<void> {
    await Parser.init({ locateFile: () => path.join(assets, "web-tree-sitter.wasm") });
    for (const language of ["c", "cpp"]) {
      const parser = new Parser();
      parser.setLanguage(await Language.load(path.join(assets, `tree-sitter-${language}.wasm`)));
      this.parsers.set(language, parser);
    }
  }

  parse(uri: string, text: string): IndexedFile {
    const { tree, language, hash } = this.syntax(uri, text);
    return extractFile(uri, text, language, tree.rootNode, hash);
  }

  declarations(uri: string, text: string): Pick<IndexedFile, "uri" | "symbols"> {
    const { tree, language, hash } = this.syntax(uri, text);
    return { uri, symbols: extractFile(uri, text, language, tree.rootNode, hash, true).symbols };
  }

  syntax(uri: string, text: string) {
    const previous = this.recent.get(uri);
    if (previous?.text === text) return previous;
    const language = /\.(?:cc|cpp|cxx|hpp|hh|hxx|inl)$/i.test(uri) || /\b(?:namespace|template|class)\s+[\w{<]/.test(text) ? "cpp" : "c";
    if (previous && previous.language === language && previous.text !== text) {
      let start = 0;
      while (start < text.length && start < previous.text.length && text[start] === previous.text[start]) start++;
      let oldEnd = previous.text.length, newEnd = text.length;
      while (oldEnd > start && newEnd > start && previous.text[oldEnd - 1] === text[newEnd - 1]) { oldEnd--; newEnd--; }
      const point = (source: string, index: number) => {
        const prefix = source.slice(0, index), newline = prefix.lastIndexOf("\n");
        return { row: prefix.split("\n").length - 1, column: index - newline - 1 };
      };
      previous.tree.edit(new Edit({ startIndex: start, oldEndIndex: oldEnd, newEndIndex: newEnd,
        startPosition: point(text, start), oldEndPosition: point(previous.text, oldEnd), newEndPosition: point(text, newEnd) }));
    }
    const tree = this.parsers.get(language)!.parse(text, previous?.language === language ? previous.tree : undefined);
    if (!tree) throw new Error("Tree-sitter did not return a syntax tree");
    previous?.tree.delete();
    this.recent.delete(uri);
    const current = { tree, text, language: language as IndexedFile["language"], hash: createHash("sha256").update(text).digest("hex") };
    this.recent.set(uri, current);
    if (this.recent.size > 8) {
      const oldest = this.recent.keys().next().value!;
      this.recent.get(oldest)!.tree.delete(); this.recent.delete(oldest);
    }
    return current;
  }

  completionContext(file: IndexedFile, offset: number): CompletionContext | null | undefined {
    const cached = this.recent.get(file.uri);
    if (!cached || cached.hash !== file.hash) return undefined;
    const { text, tree } = cached;
    if (offset < 0 || offset > text.length) return null;
    const point = Math.max(0, offset - 1);
    for (let node = tree.rootNode.descendantForIndex(point); node; node = node.parent) {
      if (/^(comment|string_literal|char_literal|raw_string_literal|string_content|system_lib_string)$/.test(node.type)) return null;
    }
    const prefix = text.slice(Math.max(0, offset - 1024), offset).match(/\w+$/)?.[0] ?? "";
    if (/^\d/.test(prefix)) return null;
    const before = text.slice(0, offset - prefix.length).trimEnd();
    if (before.endsWith("::")) {
      const qualifier = before.match(/([a-zA-Z_]\w*(?:::[a-zA-Z_]\w*)*)\s*::$/)?.[1];
      return qualifier ? { offset, prefix, qualifier } : null;
    }
    if (before.endsWith(".") || before.endsWith("->")) {
      const operator = before.length - (before.endsWith(".") ? 1 : 2);
      // The grammar normally supplies a missing field_identifier after an
      // unfinished operator. At EOF the receiver can instead sit in ERROR.
      const end = before.slice(0, operator).trimEnd().length;
      if (!end) return null;
      let receiver = tree.rootNode.descendantForIndex(end - 1);
      while (receiver?.parent && receiver.parent.endIndex === end &&
        ["field_expression", "parenthesized_expression", "subscript_argument_list", "subscript_expression", "call_expression", "qualified_identifier"].includes(receiver.parent.type)) {
        receiver = receiver.parent;
      }
      const member = receiver?.endIndex === end && memberChain(receiver);
      return member ? { offset, prefix, member } : null;
    }
    return { offset, prefix };
  }

  dispose(): void {
    for (const entry of this.recent.values()) entry.tree.delete();
    for (const parser of this.parsers.values()) parser.delete();
    this.recent.clear(); this.parsers.clear();
  }
}

function extractFile(uri: string, text: string, language: IndexedFile["language"], root: Node, hash: string, declarationsOnly = false): IndexedFile {
  const symbols: IndexedSymbol[] = [], scopes: IndexedScope[] = [];
  const scopeNodes = new Map<number, string>(), ownerNodes = new Map<number, string>();
  const definitions = new Set<number>();
  const prototypes = new Set<number>();
  const symbolMap = new Map<string, IndexedSymbol>();
  const fileScope = "file";
  scopes.push({ id: fileScope, start: 0, end: text.length });
  let errors = 0;
  const declarationsPending: Array<{ node: Node; scope: string; container?: string; owner?: string }> = [];
  function add(name: Node, node: Node, kind: number, scope: string, container: string | undefined, definition: boolean, local: boolean, declaredType?: string): IndexedSymbol {
    const parent = container ? symbolMap.get(container) : undefined;
    const qualified = node.childForFieldName("declarator")?.text.split("(", 1)[0] ?? "";
    const qualifiedName = qualified.includes("::") ? qualified.trim().replace(/^[*&\s]+/, "") : parent ? `${parent.qualifiedName}::${name.text}` : name.text;
    const symbol: IndexedSymbol = { id: `${uri}#${name.startIndex}:${name.text}`, name: name.text, qualifiedName, kind, uri,
      range: rangeOf(node), selectionRange: rangeOf(name), start: node.startIndex, end: node.endIndex, nameStart: name.startIndex,
      scope, container, definition, local, facts: 0, fileLocal: !container && /\bstatic\b/.test(node.text.slice(0, Math.max(0, name.startIndex - node.startIndex))),
      typeName: declaredType, signature: node.text.split(/\{|\n/, 1)[0].trim().slice(0, 1000) };
    if (kind === 14 && node.type.startsWith("preproc_")) symbol.signature = node.text.trim().slice(0, 2000);
    if ([6, 8, 12, 13].includes(kind)) {
      if (node.namedChildren.some(child => child?.type === "storage_class_specifier" && child.text === "static")) {
        symbol.facts = SymbolFact.Static;
      }
      if ((kind === 8 || kind === 13) && isReadonly(name, node)) {
        symbol.facts = (symbol.facts ?? 0) | SymbolFact.Readonly;
      }
    }
    symbols.push(symbol); symbolMap.set(symbol.id, symbol); definitions.add(name.startIndex);
    return symbol;
  }
  function walk(node: Node, scope: string, container?: string, owner?: string): void {
    if (node.type === "ERROR" || node.isMissing) errors++;
    let nextScope = scope, nextContainer = container, nextOwner = owner;
    const local = Boolean(owner && [6, 12].includes(symbolMap.get(owner)?.kind ?? 0));
    if (node.type === "namespace_definition" || (tags[node.type] && node.childForFieldName("body"))) {
      const name = node.childForFieldName("name") ?? (node.parent?.type === "type_definition" ? declaratorName(node.parent.childForFieldName("declarator")) : undefined);
      if (name) {
        const symbol = add(name, node.parent?.type === "type_definition" && !node.childForFieldName("name") ? node.parent : node, node.type === "namespace_definition" ? 3 : tags[node.type], scope, container, true, local);
        nextContainer = symbol.id;
      }
      nextScope = `scope:${node.startIndex}`;
      scopes.push({ id: nextScope, parent: scope, start: node.startIndex, end: node.endIndex, container: nextContainer });
      scopeNodes.set(node.id, nextScope);
    } else if (node.type === "function_definition") {
      const name = declaratorName(node.childForFieldName("declarator"));
      if (name) {
        const symbol = add(name, node, container && symbolMap.get(container)?.kind !== 3 ? 6 : 12, scope, container, true, false, typeName(node.childForFieldName("type")));
        nextOwner = symbol.id;
        nextScope = `scope:${node.startIndex}`;
        scopes.push({ id: nextScope, parent: scope, start: node.startIndex, end: node.endIndex, container });
        scopeNodes.set(node.id, nextScope); ownerNodes.set(node.id, symbol.id);
      }
    } else if (node.type === "compound_statement" || node.type === "for_statement") {
      nextScope = `block:${node.startIndex}`;
      scopes.push({ id: nextScope, parent: scope, start: node.startIndex, end: node.endIndex, container });
      scopeNodes.set(node.id, nextScope);
    } else if (node.type === "preproc_def" || node.type === "preproc_function_def") {
      const name = node.childForFieldName("name");
      if (name) { const symbol = add(name, node, 14, fileScope, undefined, true, false); nextOwner = symbol.id; ownerNodes.set(node.id, symbol.id); }
      if (node.type === "preproc_function_def") {
        nextScope = `macro:${node.startIndex}`;
        scopes.push({ id: nextScope, parent: fileScope, start: node.startIndex, end: node.endIndex }); scopeNodes.set(node.id, nextScope);
        for (const parameter of node.childForFieldName("parameters")?.namedChildren ?? []) {
          if (parameter.type === "identifier") add(parameter, parameter, 13, nextScope, undefined, true, true).facts = SymbolFact.Parameter;
        }
      }
    } else if (node.type === "enumerator") {
      const name = node.childForFieldName("name");
      if (name) add(name, node, 22, scope, container, true, local);
    } else if (declarations.has(node.type)) {
      const declarators = node.type === "alias_declaration" ? [node.childForFieldName("name")] : node.childrenForFieldName("declarator");
      for (const declarator of declarators) {
        const parameter = node.type.includes("parameter");
        if (parameter && (!local || declarations.has(node.parent?.parent?.parent?.type ?? ""))) {
          const name = declaratorName(declarator);
          if (name) prototypes.add(name.startIndex);
          continue;
        }
        const declaredType = node.childForFieldName("type");
        if (node.type === "type_definition" && declaredType && tags[declaredType.type] && declaredType.childForFieldName("body") && !declaredType.childForFieldName("name")) continue;
        const name = declaratorName(declarator);
        if (!name) continue;
        const alias = node.type === "type_definition" || node.type === "alias_declaration";
        const form = callableForm(name, node);
        const fn = !alias && form === "function";
        const kind = alias ? 26 : fn ? 12 : node.type === "field_declaration" ? 8 : 13;
        const symbol = add(name, node, kind, scope, container, !fn && !/\bextern\b/.test(node.text), local || node.type.includes("parameter"), typeName(node.childForFieldName("type")));
        if (alias) symbol.definition = true;
        if (form === "pointer" || node.type === "alias_declaration" && callbackAlias(declaredType)) {
          symbol.facts = (symbol.facts ?? 0) | SymbolFact.FunctionPointer;
        }
        if (parameter) symbol.facts = (symbol.facts ?? 0) | SymbolFact.Parameter;
        if (fn && node.type === "field_declaration") symbol.facts = (symbol.facts ?? 0) | SymbolFact.Method;
        // Local initializers execute in their containing function (including static locals).
        if (!local && declarator?.type === "init_declarator") ownerNodes.set(declarator.id, symbol.id);
      }
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) declarationsPending.push({ node: children[i], scope: nextScope, container: nextContainer, owner: nextOwner });
  }
  declarationsPending.push({ node: root, scope: fileScope });
  while (declarationsPending.length) {
    const frame = declarationsPending.pop()!;
    walk(frame.node, frame.scope, frame.container, frame.owner);
  }
  const occurrences: IndexedOccurrence[] = [];
  if (declarationsOnly) return { uri, hash, language, errors, symbols, occurrences, scopes };
  const referencesPending: Array<{ node: Node; scope: string; owner?: string }> = [];
  function references(node: Node, scope: string, owner?: string): void {
    scope = scopeNodes.get(node.id) ?? scope;
    owner = ownerNodes.get(node.id) ?? owner;
    if (names.has(node.type) && !definitions.has(node.startIndex)) {
      const parent = node.parent;
      const field = parent?.type === "field_expression" && parent.childForFieldName("field")?.id === node.id;
      let expression = field ? parent : node;
      if (expression.parent?.type === "qualified_identifier") expression = expression.parent;
      occurrences.push({ name: node.text, range: rangeOf(node), start: node.startIndex, scope, owner,
        facts: prototypes.has(node.startIndex) ? UseFact.PrototypeParameter :
          node.type === "type_identifier" ? (parent && tags[parent.type] ? UseFact.Tag : UseFact.TypeName) :
          (field || parent?.type === "field_designator" ? UseFact.Member : 0) | expressionFacts(expression),
        call: expression.parent?.type === "call_expression" && expression.parent.childForFieldName("function")?.id === expression.id,
        member: field ? memberChain(parent.childForFieldName("argument")) : undefined,
        initializer: parent?.type === "field_designator" ? initializerPath(parent) : undefined,
        qualifier: expression.type === "qualified_identifier" ? expression.text.slice(0, -(node.text.length + 2)) : undefined });
    } else if (node.type === "preproc_arg") {
      // Replacement text is opaque in the grammar; retain spelling references,
      // never pretend that these are expanded semantic calls.
      const masked = node.text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, value => value.replace(/[^\n]/g, " "));
      let line = node.startPosition.row, lineStart = -node.startPosition.column, previous = 0;
      const params = new Set(node.parent?.childForFieldName("parameters")?.namedChildren.map(p => p.text));
      for (const match of masked.matchAll(/\b[A-Za-z_]\w*\b/g)) {
        const gap = masked.slice(previous, match.index);
        for (let i = gap.indexOf("\n"); i !== -1; i = gap.indexOf("\n", i + 1)) {
          line++; lineStart = previous + i + 1;
        }
        previous = match.index + match[0].length;
        const character = match.index - lineStart;
        const facts = !params.has(match[0]) && /(?:->|\.)\s*$/.test(gap) ? UseFact.Member : 0;
        occurrences.push({ name: match[0], facts, range: { start: { line, character }, end: { line, character: character + match[0].length } }, start: node.startIndex + match.index, scope, owner, call: false });
      }
    }
    if (node.type !== "preproc_arg") {
      const children = node.namedChildren;
      for (let i = children.length - 1; i >= 0; i--) referencesPending.push({ node: children[i], scope, owner });
    }
  }
  referencesPending.push({ node: root, scope: fileScope });
  while (referencesPending.length) {
    const frame = referencesPending.pop()!;
    references(frame.node, frame.scope, frame.owner);
  }
  return { uri, hash, language, errors, symbols, occurrences, scopes };
}
