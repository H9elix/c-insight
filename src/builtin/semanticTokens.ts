import { SymbolFact, UseFact, type IndexedFile, type IndexedOccurrence, type IndexedSymbol, type SourceRange } from "./model";
import { QueryGuard } from "./queryGuard";

// Shared wire legend for the worker, VS Code and Code Preview. Scope names
// match the selectors used by clangd themes; identities remain syntax-derived.
export const builtinLegend = {
  tokenTypes: ["namespace", "type", "class", "struct", "enum", "enumMember", "function", "method", "variable", "parameter", "property", "macro"],
  tokenModifiers: ["declaration", "definition", "functionScope", "fileScope", "globalScope", "classScope",
    "static", "readonly", "functionPointer", "indirectCall", "modification"],
};
const type = Object.fromEntries(builtinLegend.tokenTypes.map((name, i) => [name, i]));
const mod = Object.fromEntries(builtinLegend.tokenModifiers.map((name, i) => [name, 1 << i]));
const kinds: Record<number, number> = {
  3: type.namespace, 5: type.class, 6: type.method, 8: type.property, 10: type.enum,
  12: type.function, 13: type.variable, 14: type.macro, 22: type.enumMember, 23: type.struct, 26: type.type,
};
type Identity = (symbol: IndexedSymbol) => { kind: number; flags: number };

function identity(symbol: IndexedSymbol, callbackType: (name: string) => boolean) {
  const facts = symbol.facts ?? 0;
  const kind = facts & SymbolFact.Parameter ? type.parameter : facts & SymbolFact.Method ? type.method : kinds[symbol.kind];
  let flags = symbol.local ? mod.functionScope : kind === type.property || kind === type.method
    ? mod.classScope : symbol.fileLocal ? mod.fileScope : mod.globalScope;
  if (facts & SymbolFact.Static) flags |= mod.static;
  if (facts & SymbolFact.Readonly) flags |= mod.readonly;
  if ((facts & SymbolFact.FunctionPointer) ||
    ([8, 13, 26].includes(symbol.kind) && symbol.typeName && callbackType(symbol.typeName))) flags |= mod.functionPointer;
  return { kind, flags };
}

function reference(use: IndexedOccurrence, resolve: (use: IndexedOccurrence) => IndexedSymbol[], identify: Identity) {
  if ((use.facts ?? 0) & UseFact.PrototypeParameter) {
    return { kind: type.parameter, flags: mod.declaration | mod.functionScope };
  }
  const member = (use.facts ?? 0) & UseFact.Member;
  // A receiver such as get_table()[i] may have an unknown type. Do not
  // borrow a same-name local's color or claim a method solely from "()".
  let candidates = member && !use.member && !use.initializer ? [] : resolve(use);
  // C permits a tag and a typedef to share a spelling: struct Frame vs Frame.
  if ((use.facts ?? 0) & UseFact.Tag) candidates = candidates.filter(s => [5, 10, 23].includes(s.kind));
  if ((use.facts ?? 0) & UseFact.TypeName) {
    candidates = candidates.filter(s => [5, 10, 23, 26].includes(s.kind));
    if (candidates.some(s => s.kind === 26)) candidates = candidates.filter(s => s.kind === 26);
  }
  if (!candidates.length && (!member || use.call)) return;
  const common = candidates.length ? identify(candidates[0]) : { kind: type.property, flags: mod.classScope };
  for (let i = 1; i < candidates.length; i++) {
    const other = identify(candidates[i]);
    if (common.kind !== other.kind) return;
    common.flags &= other.flags;
  }
  if ([type.parameter, type.property, type.variable].includes(common.kind)) {
    if ((use.facts ?? 0) & UseFact.Modification) common.flags |= mod.modification;
    if ((common.flags & mod.functionPointer) && (use.call || (use.facts ?? 0) & UseFact.WrappedCallee)) common.flags |= mod.indirectCall;
  }
  return common;
}

export interface TokenRequest {
  range?: SourceRange;
  cancelled?: Int32Array;
}

/** Line offsets let a preview reuse full-document tokens without walking the prefix.
 * A sliced stream starts with absolute UTF-16 coordinates again. */
export class TokenLines {
  private readonly lines: Uint32Array;
  constructor(readonly data: Uint32Array) {
    this.lines = new Uint32Array(data.length / 5);
    let line = 0;
    for (let i = 0; i < this.lines.length; i++) this.lines[i] = line += data[5 * i];
  }

  slice(range: SourceRange): Uint32Array {
    const { data, lines } = this;
    let first = 0, last = lines.length;
    while (first < last) {
      const mid = (first + last) >>> 1;
      if (lines[mid] < range.start.line) first = mid + 1;
      else last = mid;
    }
    let column = 0;
    while (lines[first] === range.start.line && column + data[5 * first + 1] < range.start.character) {
      column += data[5 * first++ + 1];
    }
    if (first === lines.length || lines[first] > range.end.line) return new Uint32Array();
    const start = (lines[first] === range.start.line ? column : 0) + data[5 * first + 1];
    last = first;
    while (last < lines.length && lines[last] <= range.end.line) {
      const offset = 5 * last;
      column = (data[offset] ? 0 : column) + data[offset + 1];
      if (lines[last] === range.end.line && column + data[offset + 2] > range.end.character) break;
      last++;
    }
    if (first === last) return new Uint32Array();
    const slice = data.slice(5 * first, 5 * last);
    slice[0] = lines[first]; slice[1] = start;
    return slice;
  }
}

/** Encode sorted UTF-16 ranges as the five-integer VS Code wire format. */
export function classifyTokens(file: IndexedFile, request: TokenRequest,
  resolve: (use: IndexedOccurrence) => IndexedSymbol[], named: (name: string) => IndexedSymbol[],
  guard = new QueryGuard(undefined, request.cancelled)): Uint32Array | undefined {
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
  const callbacks = new Map<string, boolean>();
  function callbackType(name: string, depth = 0): boolean {
    if (callbacks.has(name)) return callbacks.get(name)!;
    if (depth >= 8) return false;
    const aliases = named(name.split("::").at(-1)!).filter(s => s.kind === 26 && (!name.includes("::") || s.qualifiedName === name));
    callbacks.set(name, false); // break alias cycles
    try {
      const found = aliases.length > 0 && aliases.every(a =>
        ((a.facts ?? 0) & SymbolFact.FunctionPointer) || (a.typeName && callbackType(a.typeName, depth + 1)));
      callbacks.set(name, found);
      return found;
    } catch (error) { callbacks.delete(name); throw error; }
  }
  const identify: Identity = symbol => {
    const token = identity(symbol, callbackType);
    if (token.kind === type.function && symbol.qualifiedName.includes("::")) {
      const members = named(symbol.name).filter(s => s.qualifiedName === symbol.qualifiedName &&
        (s.kind === 6 || ((s.facts ?? 0) & SymbolFact.Method)));
      if (members.length) {
        token.kind = type.method;
        token.flags = mod.classScope;
        if (members.every(m => (m.facts ?? 0) & SymbolFact.Static)) token.flags |= mod.static;
      }
    }
    return token;
  };
  for (let i = 0; i < file.symbols.length; i++) {
    if ((i & 127) === 0 && stopped()) return;
    const symbol = file.symbols[i];
    const line = symbol.selectionRange.start.line;
    if (range && (line < range.start.line || line > range.end.line)) continue;
    const token = guard.token(() => identify(symbol));
    if (!token) continue;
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
    const token = guard.token(() => reference(use, resolve, identify));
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
