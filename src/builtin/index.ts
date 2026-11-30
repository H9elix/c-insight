import type { IndexedFile, IndexedOccurrence, IndexedSymbol, SourcePosition, SourceRange } from "./model";

const callable = (symbol: IndexedSymbol): boolean => symbol.kind === 12 || symbol.kind === 6;
const types = new Set([5, 10, 23, 26]);
const contains = (range: SourceRange, point: SourcePosition): boolean =>
  (point.line > range.start.line || point.line === range.start.line && point.character >= range.start.character) &&
  (point.line < range.end.line || point.line === range.end.line && point.character <= range.end.character);
const location = (symbol: IndexedSymbol) => ({ uri: symbol.uri, range: symbol.selectionRange });
const item = (symbol: IndexedSymbol) => ({ name: symbol.name, kind: symbol.kind, detail: symbol.signature,
  uri: symbol.uri, range: symbol.range, selectionRange: symbol.selectionRange, data: { treeSitterId: symbol.id } });

/** An explicit syntax-derived index, not an implicit language-provider fallback. */
export class BuiltinIndex {
  readonly files = new Map<string, IndexedFile>();
  private readonly symbols = new Map<string, IndexedSymbol>();
  private readonly names = new Map<string, IndexedSymbol[]>();
  private readonly fileNames = new Map<string, Map<string, IndexedSymbol[]>>();
  private readonly scopeMaps = new WeakMap<IndexedFile, Map<string, IndexedFile["scopes"][number]>>();
  private readonly memberResolutions = new Map<string, IndexedSymbol[]>();
  private readonly occurrences = new Map<string, { files: IndexedFile[]; indexes: number[] }>();
  private readonly resolutions = new Map<string, IndexedSymbol[]>();

  replace(files: Iterable<IndexedFile>): void {
    this.files.clear();
    for (const file of files) this.files.set(file.uri, file);
    this.rebuild();
  }

  update(file: IndexedFile): void {
    this.remove(file.uri);
    this.files.set(file.uri, file);
    this.add(file); this.resolutions.clear(); this.memberResolutions.clear();
  }
  remove(uri: string): void {
    const previous = this.files.get(uri); if (!previous) return;
    for (const symbol of previous.symbols) this.symbols.delete(symbol.id);
    for (const name of new Set(previous.symbols.map(symbol => symbol.name))) {
      const group = (this.names.get(name) ?? []).filter(symbol => symbol.uri !== uri);
      if (group.length) this.names.set(name, group); else this.names.delete(name);
    }
    for (const name of new Set(previous.occurrences.map(occurrence => occurrence.name))) {
      const previous = this.occurrences.get(name);
      if (!previous) continue;
      const group = { files: [] as IndexedFile[], indexes: [] as number[] };
      for (let i = 0; i < previous.files.length; i++) if (previous.files[i].uri !== uri) { group.files.push(previous.files[i]); group.indexes.push(previous.indexes[i]); }
      if (group.files.length) this.occurrences.set(name, group); else this.occurrences.delete(name);
    }
    this.files.delete(uri); this.fileNames.delete(uri); this.resolutions.clear(); this.memberResolutions.clear();
  }

  private rebuild(): void {
    this.symbols.clear(); this.names.clear(); this.fileNames.clear(); this.occurrences.clear(); this.resolutions.clear(); this.memberResolutions.clear();
    for (const file of this.files.values()) this.add(file);
  }

  private add(file: IndexedFile): void {
      const local = new Map<string, IndexedSymbol[]>();
      this.fileNames.set(file.uri, local);
      for (const symbol of file.symbols) {
        this.symbols.set(symbol.id, symbol);
        const group = this.names.get(symbol.name) ?? []; group.push(symbol); this.names.set(symbol.name, group);
        const fileGroup = local.get(symbol.name) ?? []; fileGroup.push(symbol); local.set(symbol.name, fileGroup);
      }
      for (let i = 0; i < file.occurrences.length; i++) {
        const name = file.occurrences[i].name;
        const group = this.occurrences.get(name) ?? { files: [], indexes: [] };
        group.files.push(file); group.indexes.push(i); this.occurrences.set(name, group);
      }
  }

  private canonical(symbol: IndexedSymbol): IndexedSymbol[] {
    if (symbol.local || symbol.definition) return [symbol];
    const definitions = (this.names.get(symbol.name) ?? []).filter(candidate => candidate.definition &&
      candidate.qualifiedName === symbol.qualifiedName && !candidate.local &&
      (callable(symbol) ? callable(candidate) : candidate.kind === symbol.kind) &&
      (!candidate.fileLocal && !symbol.fileLocal || candidate.uri === symbol.uri));
    return definitions.length ? definitions : [symbol];
  }

  private functionLikeMacros(name: string): IndexedSymbol[] {
    return (this.names.get(name) ?? []).filter(symbol => {
      if (symbol.kind !== 14) return false;
      const file = this.files.get(symbol.uri); if (!file) return false;
      let scopes = this.scopeMaps.get(file);
      if (!scopes) { scopes = new Map(file.scopes.map(scope => [scope.id, scope])); this.scopeMaps.set(file, scopes); }
      // Function-like macro scopes are already preserved by the parser and snapshot codec.
      return scopes.has(`macro:${symbol.start}`);
    });
  }

  private lexical(file: IndexedFile, occurrence: IndexedOccurrence): IndexedSymbol[] {
    const candidates = this.names.get(occurrence.name) ?? [];
    const ancestors: string[] = [];
    let current: string | undefined = occurrence.scope;
    let scopes = this.scopeMaps.get(file);
    if (!scopes) { scopes = new Map(file.scopes.map(scope => [scope.id, scope])); this.scopeMaps.set(file, scopes); }
    while (current) { ancestors.push(current); current = scopes.get(current)?.parent; }
    for (const ancestor of ancestors) {
      const local = (this.fileNames.get(file.uri)?.get(occurrence.name) ?? []).filter(symbol => symbol.scope === ancestor &&
        (!symbol.local || symbol.nameStart <= occurrence.start));
      if (local.length) return local.flatMap(symbol => this.canonical(symbol));
    }
    const container = ancestors.map(scope => scopes.get(scope)?.container).find(Boolean);
    const namespace = container ? this.symbols.get(container)?.qualifiedName : undefined;
    const global = candidates.filter(symbol => !symbol.local && (!symbol.fileLocal || symbol.uri === file.uri) &&
      symbol.kind !== 8 && (!occurrence.qualifier || symbol.qualifiedName === `${occurrence.qualifier}::${occurrence.name}`));
    const qualified = namespace ? global.filter(symbol => symbol.qualifiedName === `${namespace}::${occurrence.name}`) : [];
    return (qualified.length ? qualified : global).flatMap(symbol => this.canonical(symbol));
  }

  private members(type: string | undefined, name: string, depth = 0): IndexedSymbol[] {
    if (!type || depth > 8) return [];
    const cacheKey = `${type}:${name}`;
    if (depth === 0 && this.memberResolutions.has(cacheKey)) return this.memberResolutions.get(cacheKey)!;
    const shortName = type.split("::").at(-1)!;
    const owners = (this.names.get(shortName) ?? []).filter(symbol => types.has(symbol.kind) &&
      (!type.includes("::") || symbol.qualifiedName === type));
    const result: IndexedSymbol[] = [];
    for (const owner of owners) {
      const members = (this.names.get(name) ?? []).filter(symbol => symbol.container === owner.id);
      result.push(...members);
      if (owner.kind === 26 && owner.typeName !== owner.name) result.push(...this.members(owner.typeName, name, depth + 1));
    }
    if (depth === 0) {
      if (this.memberResolutions.size >= 10000) this.memberResolutions.clear();
      this.memberResolutions.set(cacheKey, result);
    }
    return result;
  }

  private resolve(file: IndexedFile, occurrence: IndexedOccurrence): IndexedSymbol[] {
    const key = `${file.uri}:${occurrence.start}`;
    const cached = this.resolutions.get(key); if (cached) return cached;
    let result: IndexedSymbol[];
    // A direct MACRO(...) invocation takes precedence over ordinary lexical variables.
    // Bare names, parenthesized callees and opaque macro-parameter text keep lexical binding.
    const macros = occurrence.call && !occurrence.member && !occurrence.qualifier ? this.functionLikeMacros(occurrence.name) : [];
    if (macros.length) result = macros;
    else if (occurrence.member) {
      const [base, ...fields] = occurrence.member;
      let owners = this.lexical(file, { ...occurrence, name: base, member: undefined, qualifier: undefined });
      if (base === "this") {
        const scope = file.scopes.find(scope => scope.id === occurrence.scope);
        const container = scope?.container ? this.symbols.get(scope.container) : undefined;
        owners = container ? [{ ...container, typeName: container.name }] : [];
      }
      for (const field of fields) owners = owners.flatMap(owner => this.members(owner.typeName, field));
      result = owners.flatMap(owner => this.members(owner.typeName, occurrence.name));
      // Preserve ambiguous candidates; never claim a spelling-only fallback is
      // a proven same-instance/type relation.
      if (!result.length) result = (this.names.get(occurrence.name) ?? []).filter(symbol => symbol.kind === 8 || symbol.kind === 6);
    } else result = this.lexical(file, occurrence);
    result = [...new Map(result.map(symbol => [symbol.id, symbol])).values()];
    if (this.resolutions.size >= 50000) this.resolutions.clear();
    this.resolutions.set(key, result);
    return result;
  }

  private at(uri: string, position: SourcePosition): IndexedSymbol[] {
    const file = this.files.get(uri); if (!file) return [];
    const declaration = file.symbols.filter(symbol => contains(symbol.selectionRange, position));
    if (declaration.length) return declaration.flatMap(symbol => this.canonical(symbol));
    const occurrence = file.occurrences.find(occurrence => contains(occurrence.range, position));
    return occurrence ? this.resolve(file, occurrence) : [];
  }

  private references(symbols: IndexedSymbol[], includeDeclaration: boolean) {
    const ids = new Set(symbols.flatMap(symbol => this.canonical(symbol)).map(symbol => symbol.id));
    const result: Array<{ uri: string; range: SourceRange }> = [];
    for (const name of new Set(symbols.map(symbol => symbol.name))) {
      for (const { file, occurrence } of this.occurrencesOf(name)) {
        if (this.resolve(file, occurrence).some(symbol => ids.has(symbol.id))) result.push({ uri: file.uri, range: occurrence.range });
      }
      if (includeDeclaration) for (const symbol of this.names.get(name) ?? []) {
        if (this.canonical(symbol).some(symbol => ids.has(symbol.id))) result.push(location(symbol));
      }
    }
    return result;
  }

  query(method: string, params: any): unknown {
    const uri: string = params.textDocument?.uri;
    const symbols = params.position ? this.at(uri, params.position) : [];
    if (method === "textDocument/definition") return symbols.map(location);
    if (method === "textDocument/declaration") {
      const ids = new Set(symbols.map(symbol => symbol.id));
      return symbols.flatMap(symbol => (this.names.get(symbol.name) ?? []).filter(candidate =>
        this.canonical(candidate).some(target => ids.has(target.id)) && !candidate.definition).map(location));
    }
    if (method === "textDocument/references") return this.references(symbols, Boolean(params.context?.includeDeclaration));
    if (method === "textDocument/hover") return symbols[0] ? { contents: { kind: "markdown", value: `\`\`\`cpp\n${symbols[0].signature}\n\`\`\`` } } : null;
    if (method === "textDocument/symbolInfo") return symbols.map(symbol => ({ name: symbol.name, containerName: symbol.qualifiedName, usr: symbol.id, id: symbol.id }));
    if (method === "textDocument/signatureHelp") return null;
    if (method === "textDocument/prepareCallHierarchy") return symbols.map(item);
    if (method === "textDocument/documentHighlight") return this.references(symbols, true).filter(entry => entry.uri === uri).map(entry => ({ range: entry.range, kind: 1 }));
    if (method === "textDocument/documentSymbol") {
      const file = this.files.get(uri); if (!file) return [];
      const outline = file.symbols.filter(symbol => !symbol.local);
      const convert = (symbol: IndexedSymbol): any => ({ name: symbol.name, detail: symbol.signature, kind: symbol.kind,
        range: symbol.range, selectionRange: symbol.selectionRange, children: outline.filter(child => child.container === symbol.id).map(convert) });
      return outline.filter(symbol => !symbol.container).map(convert);
    }
    if (method === "workspace/symbol") {
      const query = String(params.query ?? "").toLocaleLowerCase();
      return [...this.symbols.values()].filter(symbol => !symbol.local && symbol.name.toLocaleLowerCase().includes(query))
        .map(symbol => ({ name: symbol.name, kind: symbol.kind, location: location(symbol), containerName: symbol.qualifiedName }));
    }
    const root = this.symbols.get(params.item?.data?.treeSitterId) ??
      this.at(params.item?.uri, params.item?.selectionRange?.start ?? { line: -1, character: -1 })[0];
    if (method === "callHierarchy/incomingCalls") {
      if (!root) return [];
      const ids = new Set(this.canonical(root).map(symbol => symbol.id));
      const groups = new Map<string, { from: ReturnType<typeof item>; fromRanges: SourceRange[] }>();
      for (const { file, occurrence } of this.occurrencesOf(root.name)) {
        if (!occurrence.owner || !this.resolve(file, occurrence).some(symbol => ids.has(symbol.id))) continue;
        const owner = this.symbols.get(occurrence.owner); if (!owner) continue;
        const group = groups.get(owner.id) ?? { from: item(owner), fromRanges: [] };
        group.fromRanges.push(occurrence.range); groups.set(owner.id, group);
      }
      return [...groups.values()];
    }
    if (method === "callHierarchy/outgoingCalls") {
      if (!root) return [];
      const groups = new Map<string, { to: ReturnType<typeof item>; fromRanges: SourceRange[] }>();
      const file = this.files.get(root.uri); if (!file) return [];
      for (const occurrence of file.occurrences) {
        if (occurrence.owner !== root.id || !occurrence.call) continue;
        for (const target of this.resolve(file, occurrence)) {
          if (!callable(target) && target.kind !== 14) continue;
          const group = groups.get(target.id) ?? { to: item(target), fromRanges: [] };
          group.fromRanges.push(occurrence.range); groups.set(target.id, group);
        }
      }
      return [...groups.values()];
    }
    throw new Error(`Tree-sitter source index does not support ${method}`);
  }

  private *occurrencesOf(name: string): Iterable<{ file: IndexedFile; occurrence: IndexedOccurrence }> {
    const group = this.occurrences.get(name); if (!group) return;
    for (let i = 0; i < group.files.length; i++) yield { file: group.files[i], occurrence: group.files[i].occurrences[group.indexes[i]] };
  }
}
