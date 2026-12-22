import { SymbolFact, UseFact, type IndexedFile, type IndexedOccurrence, type IndexedSymbol, type SourceRange } from "./model";

// Shared wire legend for the worker, VS Code and Code Preview. Scope names
// match the selectors used by clangd themes; identities remain syntax-derived.
export const builtinLegend = {
  tokenTypes: ["namespace", "type", "class", "struct", "enum", "enumMember", "function", "method", "variable", "parameter", "property", "macro"],
  tokenModifiers: ["declaration", "definition", "functionScope", "fileScope", "globalScope", "classScope", "static", "readonly"],
};
const type = Object.fromEntries(builtinLegend.tokenTypes.map((name, i) => [name, i]));
const mod = Object.fromEntries(builtinLegend.tokenModifiers.map((name, i) => [name, 1 << i]));
const kinds: Record<number, number> = {
  3: type.namespace, 5: type.class, 6: type.method, 8: type.property, 10: type.enum,
  12: type.function, 13: type.variable, 14: type.macro, 22: type.enumMember, 23: type.struct, 26: type.type,
};
function identity(symbol: IndexedSymbol) {
  const facts = symbol.facts ?? 0;
  const kind = facts & SymbolFact.Parameter ? type.parameter : facts & SymbolFact.Method ? type.method : kinds[symbol.kind];
  let flags = symbol.local ? mod.functionScope : kind === type.property || kind === type.method
    ? mod.classScope : symbol.fileLocal ? mod.fileScope : mod.globalScope;
  if (facts & SymbolFact.Static) flags |= mod.static;
  if (facts & SymbolFact.Readonly) flags |= mod.readonly;
  return { kind, flags };
}

function reference(use: IndexedOccurrence, resolve: (use: IndexedOccurrence) => IndexedSymbol[]) {
  if ((use.facts ?? 0) & UseFact.PrototypeParameter) {
    return { kind: type.parameter, flags: mod.declaration | mod.functionScope };
  }
  const member = (use.facts ?? 0) & UseFact.Member;
  // A receiver such as get_table()[i] may have an unknown type. Do not
  // borrow a same-name local's color or claim a method solely from "()".
  const candidates = member && !use.member && !use.initializer ? [] : resolve(use);
  if (!candidates.length) return member && !use.call ? { kind: type.property, flags: mod.classScope } : undefined;
  const common = identity(candidates[0]);
  for (let i = 1; i < candidates.length; i++) {
    const other = identity(candidates[i]);
    if (common.kind !== other.kind) return;
    common.flags &= other.flags;
  }
  return common;
}

export interface TokenRequest {
  range?: SourceRange;
  cancelled?: Int32Array;
}

/** Encode sorted UTF-16 ranges as the five-integer VS Code wire format. */
export function classifyTokens(file: IndexedFile, request: TokenRequest,
  resolve: (use: IndexedOccurrence) => IndexedSymbol[]): Uint32Array | undefined {
  const { range, cancelled } = request;
  const stopped = () => cancelled && Atomics.load(cancelled, 0);
  const entries: { line: number; start: number; length: number; kind: number; flags: number }[] = [];
  function add(location: SourceRange, token: { kind: number; flags: number }) {
    const { start: { line, character: start }, end } = location;
    if (end.line !== line || end.character <= start || token.kind === undefined) return;
    if (range && (line < range.start.line || line > range.end.line ||
      line === range.start.line && start < range.start.character ||
      line === range.end.line && end.character > range.end.character)) return;
    entries.push({ line, start, length: end.character - start, ...token });
  }
  if (stopped()) return;
  for (const symbol of file.symbols) {
    const token = identity(symbol);
    token.flags |= mod.declaration | (symbol.definition ? mod.definition : 0);
    add(symbol.selectionRange, token);
  }
  // Occurrences are in source order, including opaque macro replacement text.
  let first = 0, last = file.occurrences.length;
  if (range) while (first < last) {
    const mid = (first + last) >>> 1;
    if (file.occurrences[mid].range.start.line < range.start.line) first = mid + 1;
    else last = mid;
  }
  for (let i = first; i < file.occurrences.length; i++) {
    if ((i & 127) === 0 && stopped()) return;
    const use = file.occurrences[i];
    if (range && use.range.start.line > range.end.line) break;
    const token = reference(use, resolve);
    if (token) add(use.range, token);
  }
  entries.sort((a, b) => a.line - b.line || a.start - b.start);
  const data = new Uint32Array(entries.length * 5);
  let line = 0, start = 0, end = 0, offset = 0;
  for (const item of entries) {
    if (item.line === line && item.start < end) continue;
    data[offset++] = item.line - line;
    data[offset++] = item.line === line ? item.start - start : item.start;
    data[offset++] = item.length;
    data[offset++] = item.kind;
    data[offset++] = item.flags;
    line = item.line; start = item.start; end = start + item.length;
  }
  return data.subarray(0, offset);
}
