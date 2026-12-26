import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { createOnigScanner, createOnigString, loadWASM } from "vscode-oniguruma";
import { INITIAL, Registry, parseRawGrammar, type StateStack } from "vscode-textmate";
import type { PreviewTokenType } from "./previewColors";

export interface SyntaxSpan {
  start: number;
  end: number;
  category: PreviewTokenType;
}

export interface SyntaxRequest {
  key: string;
  scope: string;
  text: string;
  start: number;
  end: number;
  deadline: number;
}

const categories: ReadonlyArray<readonly [RegExp, PreviewTokenType]> = [
  [/^(keyword\.control\.directive|punctuation\.definition\.directive)\b/, "directive"],
  [/^entity\.name\.other\.preprocessor\.macro\.predefined\..*VA_(ARGS|OPT)\b/, "variadic"],
  [/^(entity\.name\.function\.preprocessor|constant\.other\.macro)\b/, "macro"],
  [/^entity\.name\.label\b/, "label"],
  [/^(entity\.other|support\.other|punctuation\.section)\.attribute\b/, "attribute"],
  [/^punctuation\.separator\.(pointer-access|dot-access|scope-resolution)\b/, "memberAccess"],
  [/^storage\.modifier\.(pointer|reference)\b/, "operator"],
  [/^(storage\.modifier|storage\.type\.modifier|keyword\.other\.typedef)\b/, "modifier"],
  [/^(storage\.type\.(built-in|primitive)|support\.type\.primitive)\b/, "primitive"],
  [/^(constant\.numeric|keyword\.other\.unit)\b/, "number"],
  [/^keyword\.operator\b/, "operator"],
  [/^entity\.name\.function\.member\b/, "method"],
  [/^(entity\.name\.function|support\.function)\b/, "function"],
  [/^variable\.parameter\b/, "parameter"],
  [/^(variable\.other\.(property|member|object\.property)|entity\.name\.variable\.field)\b/, "property"],
  [/^entity\.name\.namespace\b/, "namespace"],
  [/^entity\.name\.type\.template\b/, "typeParameter"],
  [/^(entity\.name\.type|support\.type|support\.class)\b/, "type"],
  [/^(keyword|storage|constant\.language)\b/, "keyword"],
  [/^variable\./, "variable"],
];

function categoryFor(scopes: readonly string[]): PreviewTokenType | undefined {
  for (const scope of scopes) {
    if (scope.startsWith("comment.")) return "comment";
    if (scope.startsWith("string.")) {
      if (scopes.some(s => s.startsWith("constant.character.escape"))) return "escape";
      if (scopes.some(s => s.startsWith("constant.other.placeholder"))) return "format";
      return "string";
    }
  }
  for (let index = scopes.length - 1; index >= 0; index--) {
    const category = categories.find(([pattern]) => pattern.test(scopes[index]));
    if (category) return category[1];
  }
  return undefined;
}

const grammars = new Map([
  ["source.c", "c.tmLanguage.json"],
  ["source.cpp", "cpp.tmLanguage.json"],
  ["source.cpp.embedded.macro", "cpp.embedded.macro.tmLanguage.json"],
]);
const registry = new Registry({
  onigLib: readFile(join(__dirname, "textmate", "onig.wasm"))
    .then(data => loadWASM(data)).then(() => ({ createOnigScanner, createOnigString })),
  loadGrammar: async scope => {
    const name = grammars.get(scope);
    if (!name) return null;
    const source = await readFile(join(__dirname, "..", "resources", "textmate", name), "utf8");
    return parseRawGrammar(source, name);
  },
});

const documents = new Map<string, { checkpoints: Map<number, StateStack>; tail?: [number, StateStack] }>();

async function tokenize(request: SyntaxRequest): Promise<SyntaxSpan[][] | undefined> {
  const grammar = await registry.loadGrammar(request.scope);
  if (!grammar || Date.now() >= request.deadline) return undefined;
  const lines = request.text.split(/\r\n|\n|\r/);
  const cached = documents.get(request.key) ?? { checkpoints: new Map([[0, INITIAL]]) };
  const { checkpoints } = cached;
  documents.delete(request.key);
  documents.set(request.key, cached);
  if (documents.size > 2) documents.delete(documents.keys().next().value!);
  let start = 0;
  for (const line of checkpoints.keys()) {
    if (line <= request.start && line > start) start = line;
  }
  let state = checkpoints.get(start)!;
  if (cached.tail && cached.tail[0] > start && cached.tail[0] <= request.start) {
    [start, state] = cached.tail;
  }
  const result: SyntaxSpan[][] = [];
  for (let line = start; line <= request.end; line++) {
    const remaining = request.deadline - Date.now();
    if (remaining <= 0) return undefined;
    const source = lines[line];
    const tokens = grammar.tokenizeLine(source, state, remaining);
    if (tokens.stoppedEarly) return undefined;
    state = tokens.ruleStack;
    if ((line + 1) % 128 === 0) checkpoints.set(line + 1, state);
    if (!cached.tail || line + 1 >= cached.tail[0]) cached.tail = [line + 1, state];
    if (line < request.start) continue;
    const spans: SyntaxSpan[] = [];
    const macro = /^\s*#\s*define\s+/.exec(source)?.[0].length;
    for (const token of tokens.tokens) {
      let category = categoryFor(token.scopes);
      if (token.startIndex === macro && category === "macro") category = "macroDefinition";
      if (category === "function" && token.scopes.some(scope => scope.startsWith("meta.function.definition.parameters."))) {
        category = "functionDefinition";
      }
      const end = Math.min(token.endIndex, source.length);
      if (category && end > token.startIndex) {
        const previous = spans.at(-1);
        if (previous?.end === token.startIndex && previous.category === category) previous.end = end;
        else spans.push({ start: token.startIndex, end, category });
      }
    }
    result.push(spans);
  }
  return result;
}

parentPort?.on("message", (request: SyntaxRequest) => {
  void tokenize(request).then(
    result => parentPort?.postMessage(result),
    () => parentPort?.postMessage(undefined),
  );
});
