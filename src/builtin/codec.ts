import type { IndexedFile, IndexedOccurrence, SourceRange } from "./model";

/** A per-file dictionary avoids serializing repeated URIs, names and scope IDs. */
export function packFile(file: IndexedFile) {
  const strings: string[] = [], ids = new Map<string, number>();
  const string = (value: string | undefined): number => {
    if (value === undefined) return -1;
    const existing = ids.get(value); if (existing !== undefined) return existing;
    const id = strings.length; ids.set(value, id); strings.push(value); return id;
  };
  const range = (value: SourceRange) => [value.start.line, value.start.character, value.end.line, value.end.character];
  const symbols = file.symbols.map(symbol => [string(symbol.id), string(symbol.name), string(symbol.qualifiedName), symbol.kind,
    ...range(symbol.range), ...range(symbol.selectionRange), symbol.start, symbol.end, symbol.nameStart,
    string(symbol.scope), string(symbol.container), string(symbol.typeName), Number(symbol.definition),
    Number(symbol.local), Number(symbol.fileLocal) | ((symbol.facts ?? 0) << 1), string(symbol.signature)]);
  const scopes = file.scopes.map(scope => [string(scope.id), string(scope.parent), scope.start, scope.end, string(scope.container)]);
  const occurrences = file.occurrences.map(occurrence => {
    const extended = occurrence.range.end.line !== occurrence.range.start.line || occurrence.range.end.character !== occurrence.range.start.character + occurrence.name.length;
    return [string(occurrence.name), occurrence.range.start.line, occurrence.range.start.character, occurrence.start,
      string(occurrence.scope), string(occurrence.owner), Number(occurrence.call) | (extended ? 2 : 0) | (occurrence.initializer ? 4 : 0) |
        ((occurrence.facts ?? 0) << 3), string(occurrence.qualifier),
      ...(extended ? [occurrence.range.end.line, occurrence.range.end.character] : []), ...((occurrence.initializer ?? occurrence.member)?.map(string) ?? [])];
  });
  return { uri: file.uri, hash: file.hash, language: file.language, errors: file.errors, strings, symbols, scopes, occurrences };
}
export type PackedFile = ReturnType<typeof packFile>;

export function unpackFile(file: PackedFile): IndexedFile {
  if (!file || !Array.isArray(file.strings) || !Array.isArray(file.symbols) || !Array.isArray(file.occurrences) || !Array.isArray(file.scopes) || typeof file.uri !== "string") throw new Error("Invalid source index snapshot");
  const string = (id: number): string | undefined => id < 0 ? undefined : file.strings[id];
  const required = (id: number): string => { const value = string(id); if (typeof value !== "string") throw new Error("Invalid source index string"); return value; };
  const range = (entry: number[], offset: number): SourceRange => ({ start: { line: entry[offset], character: entry[offset + 1] }, end: { line: entry[offset + 2], character: entry[offset + 3] } });
  const occurrences = compactOccurrences(file.occurrences, file.strings);
  return { uri: file.uri, hash: file.hash, language: file.language, errors: file.errors,
    symbols: file.symbols.map(entry => ({ id: required(entry[0]), name: required(entry[1]), qualifiedName: required(entry[2]), kind: entry[3],
      uri: file.uri, range: range(entry, 4), selectionRange: range(entry, 8), start: entry[12], end: entry[13], nameStart: entry[14],
      scope: required(entry[15]), container: string(entry[16]), typeName: string(entry[17]), definition: Boolean(entry[18]),
      local: Boolean(entry[19]), fileLocal: Boolean(entry[20] & 1), facts: entry[20] >>> 1, signature: required(entry[21]) })),
    scopes: file.scopes.map(entry => ({ id: required(entry[0]), parent: string(entry[1]), start: entry[2], end: entry[3], container: string(entry[4]) })),
    occurrences,
  };
}

function compactOccurrences(rows: number[][], strings: string[]): IndexedOccurrence[] {
  const offsets = new Uint32Array(rows.length + 1);
  for (let i = 0; i < rows.length; i++) offsets[i + 1] = offsets[i] + rows[i].length;
  const data = new Int32Array(offsets.at(-1)!);
  for (let i = 0; i < rows.length; i++) data.set(rows[i], offsets[i]);
  const occurrence = (index: number): IndexedOccurrence => {
    const entry = data.subarray(offsets[index], offsets[index + 1]);
    const name = strings[entry[0]];
    const extended = Boolean(entry[6] & 2), memberStart = extended ? 10 : 8;
    const chain = entry.length > memberStart ? Array.from(entry.subarray(memberStart), id => strings[id]) : undefined;
    return { name, facts: entry[6] >>> 3, range: { start: { line: entry[1], character: entry[2] }, end: { line: extended ? entry[8] : entry[1], character: extended ? entry[9] : entry[2] + name.length } }, start: entry[3],
      scope: strings[entry[4]], owner: entry[5] < 0 ? undefined : strings[entry[5]], call: Boolean(entry[6] & 1), qualifier: entry[7] < 0 ? undefined : strings[entry[7]],
      member: entry[6] & 4 ? undefined : chain, initializer: entry[6] & 4 ? chain ?? [] : undefined };
  };
  // Do not retain the JSON row arrays or allocate one JS object per occurrence.
  return new Proxy({ length: offsets.length - 1 }, {
    get(target, property) {
      if (property === "length") return target.length;
      if (property === "toJSON") return () => Array.from({ length: target.length }, (_, index) => occurrence(index));
      if (property === Symbol.iterator) return function* () { for (let i = 0; i < target.length; i++) yield occurrence(i); };
      if (typeof property === "string" && /^(?:0|[1-9]\d*)$/.test(property)) return Number(property) < target.length ? occurrence(Number(property)) : undefined;
      return Reflect.get(Array.prototype, property);
    },
    has(target, property) { return property === "length" || typeof property === "string" && /^(?:0|[1-9]\d*)$/.test(property) && Number(property) < target.length; },
  }) as unknown as IndexedOccurrence[];
}
