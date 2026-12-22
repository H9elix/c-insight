import { CompletionIndex, type CompletionContext, type Suggestions } from "./completion";
import { classifyTokens, type TokenRequest } from "./semanticTokens";
import type { IndexedFile, IndexedOccurrence, IndexedSymbol, SourcePosition, SourceRange } from "./model";

const callable = (symbol: IndexedSymbol): boolean => symbol.kind === 12 || symbol.kind === 6;
const types = new Set([5, 10, 23, 26]);
const contains = (range: SourceRange, point: SourcePosition): boolean =>
  (point.line > range.start.line || point.line === range.start.line && point.character >= range.start.character) &&
  (point.line < range.end.line || point.line === range.end.line && point.character <= range.end.character);
const location = (symbol: IndexedSymbol) => ({ uri: symbol.uri, range: symbol.selectionRange });
const item = (symbol: IndexedSymbol) => ({ name: symbol.name, kind: symbol.kind, detail: symbol.signature,
  uri: symbol.uri, range: symbol.range, selectionRange: symbol.selectionRange, data: { builtinSymbolId: symbol.id } });

export function documentOutline(file: IndexedFile): unknown[] {
  const children = new Map<string | undefined, unknown[]>();
  const list = (id?: string) => {
    let nodes = children.get(id);
    if (!nodes) children.set(id, nodes = []);
    return nodes;
  };
  for (const symbol of file.symbols) if (!symbol.local) {
    list(symbol.container).push({ name: symbol.name, detail: symbol.signature, kind: symbol.kind,
      range: symbol.range, selectionRange: symbol.selectionRange, children: list(symbol.id) });
  }
  return list();
}

/** An explicit syntax-derived index, not an implicit language-provider fallback. */
export class BuiltinIndex {
  readonly files = new Map<string, IndexedFile>();
  private readonly completions = new CompletionIndex();
  private readonly byContainer = new WeakMap<IndexedFile, Map<string, IndexedSymbol[]>>();

  complete(file: IndexedFile, context: CompletionContext): Suggestions {
    if (context.qualifier) return this.completions.complete(file, context, this.childrenOf(context.qualifier, true));
    if (context.member) {
      const [name, ...fields] = context.member;
      const scope = file.scopes.filter(scope => scope.start <= context.offset && context.offset <= scope.end).at(-1);
      const container = scope?.container && this.symbols.get(scope.container);
      let owners = this.lexical(file, { name, scope: scope?.id ?? "file", start: context.offset })
        .filter(symbol => symbol.kind === 8 || symbol.kind === 13);
      if (name === "this") owners = container ? [{ ...container, typeName: container.qualifiedName }] : [];
      const uniqueType = () => owners.length && owners.every(s => s.typeName === owners[0].typeName) ? owners[0].typeName : undefined;
      for (const field of fields) owners = this.members(uniqueType(), field);
      const type = uniqueType();
      return this.completions.complete(file, context, type ? this.childrenOf(type, false) : []);
    }
    return this.completions.complete(file, context);
  }

  private childrenOf(type: string, qualified: boolean, visited = new Set<string>()): IndexedSymbol[] {
    if (visited.has(type) || visited.size >= 8) return [];
    visited.add(type);
    const result: IndexedSymbol[] = [];
    const owners = this.symbolsNamed(type.split("::").at(-1)!).filter(s =>
      (types.has(s.kind) || qualified && s.kind === 3) && (!type.includes("::") || s.qualifiedName === type));
    if (new Set(owners.map(owner => owner.qualifiedName)).size > 1) return [];
    for (const owner of owners) {
      if (owner.kind === 26 && owner.typeName) {
        result.push(...this.childrenOf(owner.typeName, qualified, visited));
        continue;
      }
      const file = this.files.get(owner.uri)!;
      let children = this.byContainer.get(file);
      if (!children) {
        this.byContainer.set(file, children = new Map());
        for (const symbol of file.symbols) if (symbol.container && !symbol.local) {
          const list = children.get(symbol.container) ?? [];
          list.push(symbol);
          children.set(symbol.container, list);
        }
      }
      result.push(...children.get(owner.id) ?? []);
    }
    return result;
  }
  private readonly symbols = new Map<string, IndexedSymbol>();
  private readonly names = new Map<string, Map<string, IndexedSymbol[]>>();
  private readonly nameCache = new Map<string, IndexedSymbol[]>();
  private readonly fileNames = new Map<string, Map<string, IndexedSymbol[]>>();
  private readonly scopeMaps = new WeakMap<IndexedFile, Map<string, IndexedFile["scopes"][number]>>();
  private readonly memberResolutions = new Map<string, IndexedSymbol[]>();
  private readonly occurrences = new Map<string, Map<IndexedFile, number[]>>();
  private readonly occurrenceNames = new WeakMap<IndexedFile, string[]>();
  private occurrenceCount = 0;
  private recoveryFileCount = 0;
  private readonly resolutions = new Map<string, IndexedSymbol[]>();

  get statistics(): { files: number; symbols: number; occurrences: number; parseErrorFiles: number } {
    return { files: this.files.size, symbols: this.symbols.size, occurrences: this.occurrenceCount, parseErrorFiles: this.recoveryFileCount };
  }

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
    for (const symbol of previous.symbols) {
      this.symbols.delete(symbol.id);
      this.completions.change(symbol, false);
    }
    for (const name of this.fileNames.get(uri)?.keys() ?? []) {
      const group = this.names.get(name)!; group.delete(uri); this.nameCache.delete(name);
      if (!group.size) this.names.delete(name);
    }
    for (const name of this.occurrenceNames.get(previous) ?? []) {
      const group = this.occurrences.get(name)!; group.delete(previous);
      if (!group.size) this.occurrences.delete(name);
    }
    this.occurrenceCount -= previous.occurrences.length; this.recoveryFileCount -= Number(previous.errors > 0);
    this.files.delete(uri); this.fileNames.delete(uri); this.resolutions.clear(); this.memberResolutions.clear();
  }

  private rebuild(): void {
    this.completions.clear();
    this.symbols.clear(); this.names.clear(); this.nameCache.clear(); this.fileNames.clear(); this.occurrences.clear(); this.resolutions.clear(); this.memberResolutions.clear();
    this.occurrenceCount = 0; this.recoveryFileCount = 0;
    for (const file of this.files.values()) this.add(file);
  }

  private add(file: IndexedFile): void {
      const local = new Map<string, IndexedSymbol[]>();
      this.fileNames.set(file.uri, local);
      for (const symbol of file.symbols) {
        this.symbols.set(symbol.id, symbol);
        this.completions.change(symbol, true);
        const fileGroup = local.get(symbol.name) ?? []; fileGroup.push(symbol); local.set(symbol.name, fileGroup);
      }
      for (const [name, symbols] of local) {
        const group = this.names.get(name) ?? new Map<string, IndexedSymbol[]>(); group.set(file.uri, symbols); this.names.set(name, group); this.nameCache.delete(name);
      }
      const positions = new Map<string, number[]>();
      for (let i = 0; i < file.occurrences.length; i++) {
        const name = file.occurrences[i].name;
        const group = positions.get(name) ?? []; group.push(i); positions.set(name, group);
      }
      for (const [name, indexes] of positions) {
        const group = this.occurrences.get(name) ?? new Map<IndexedFile, number[]>(); group.set(file, indexes); this.occurrences.set(name, group);
      }
      this.occurrenceNames.set(file, [...positions.keys()]);
      this.occurrenceCount += file.occurrences.length; this.recoveryFileCount += Number(file.errors > 0);
  }

  private symbolsNamed(name: string): IndexedSymbol[] {
    let result = this.nameCache.get(name);
    if (!result) {
      result = [...(this.names.get(name)?.values() ?? [])].flat();
      if (this.nameCache.size >= 4096) this.nameCache.clear();
      this.nameCache.set(name, result);
    }
    return result;
  }

  private canonical(symbol: IndexedSymbol): IndexedSymbol[] {
    if (symbol.local || symbol.definition) return [symbol];
    const definitions = this.symbolsNamed(symbol.name).filter(candidate => candidate.definition &&
      candidate.qualifiedName === symbol.qualifiedName && !candidate.local &&
      (callable(symbol) ? callable(candidate) : candidate.kind === symbol.kind) &&
      (!candidate.fileLocal && !symbol.fileLocal || candidate.uri === symbol.uri));
    return definitions.length ? definitions : [symbol];
  }

  private functionLikeMacros(name: string): IndexedSymbol[] {
    return this.symbolsNamed(name).filter(symbol => {
      if (symbol.kind !== 14) return false;
      const file = this.files.get(symbol.uri); if (!file) return false;
      let scopes = this.scopeMaps.get(file);
      if (!scopes) { scopes = new Map(file.scopes.map(scope => [scope.id, scope])); this.scopeMaps.set(file, scopes); }
      // Function-like macro scopes are already preserved by the parser and snapshot codec.
      return scopes.has(`macro:${symbol.start}`);
    });
  }

  private lexical(file: IndexedFile, occurrence: Pick<IndexedOccurrence, "name" | "scope" | "start" | "qualifier">): IndexedSymbol[] {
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
    const global = this.symbolsNamed(occurrence.name).filter(symbol => !symbol.local && (!symbol.fileLocal || symbol.uri === file.uri) &&
      symbol.kind !== 8 && (!occurrence.qualifier || symbol.qualifiedName === `${occurrence.qualifier}::${occurrence.name}`));
    const qualified = namespace ? global.filter(symbol => symbol.qualifiedName === `${namespace}::${occurrence.name}`) : [];
    return (qualified.length ? qualified : global).flatMap(symbol => this.canonical(symbol));
  }

  private members(type: string | undefined, name: string, depth = 0): IndexedSymbol[] {
    if (!type || depth > 8) return [];
    const cacheKey = `${type}:${name}`;
    if (depth === 0 && this.memberResolutions.has(cacheKey)) return this.memberResolutions.get(cacheKey)!;
    const shortName = type.split("::").at(-1)!;
    const owners = this.symbolsNamed(shortName).filter(symbol => types.has(symbol.kind) &&
      (!type.includes("::") || symbol.qualifiedName === type));
    const result: IndexedSymbol[] = [];
    for (const owner of owners) {
      const members = this.symbolsNamed(name).filter(symbol => symbol.container === owner.id);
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
    else if (occurrence.initializer) {
      const [base, ...path] = occurrence.initializer;
      let type = base;
      for (const field of path) {
        const choices = new Set(this.members(type, field).map(member => member.typeName));
        if (choices.size !== 1) return [];
        const next = [...choices][0];
        if (!next) return [];
        type = next;
      }
      result = this.members(type, occurrence.name).filter(member => member.kind === 8);
    }
    else if (occurrence.member) {
      const [base, ...fields] = occurrence.member;
      let owners = this.lexical(file, { ...occurrence, name: base, qualifier: undefined });
      if (base === "this") {
        const scope = file.scopes.find(scope => scope.id === occurrence.scope);
        const container = scope?.container ? this.symbols.get(scope.container) : undefined;
        owners = container ? [{ ...container, typeName: container.name }] : [];
      }
      for (const field of fields) owners = owners.flatMap(owner => this.members(owner.typeName, field));
      result = owners.flatMap(owner => this.members(owner.typeName, occurrence.name));
      // Preserve ambiguous candidates; never claim a spelling-only fallback is
      // a proven same-instance/type relation.
      if (!result.length) result = this.symbolsNamed(occurrence.name).filter(symbol => symbol.kind === 8 || symbol.kind === 6);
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

  private references(symbols: IndexedSymbol[], includeDeclaration: boolean, onlyFile?: IndexedFile) {
    const ids = new Set(symbols.flatMap(symbol => this.canonical(symbol)).map(symbol => symbol.id));
    const result: Array<{ uri: string; range: SourceRange }> = [];
    for (const name of new Set(symbols.map(symbol => symbol.name))) {
      for (const { file, occurrence } of this.occurrencesOf(name, onlyFile)) {
        if (this.resolve(file, occurrence).some(symbol => ids.has(symbol.id))) result.push({ uri: file.uri, range: occurrence.range });
      }
      if (includeDeclaration) for (const symbol of onlyFile ? this.fileNames.get(onlyFile.uri)?.get(name) ?? [] : this.symbolsNamed(name)) {
        if (this.canonical(symbol).some(symbol => ids.has(symbol.id))) result.push(location(symbol));
      }
    }
    return result;
  }

  semanticTokens(uri: string, request: TokenRequest = {}): Uint32Array | undefined {
    const file = this.files.get(uri);
    return file && classifyTokens(file, request, use => this.resolve(file, use), name => this.symbolsNamed(name));
  }

  query(method: string, params: any): unknown {
    const uri: string = params.textDocument?.uri;
    const symbols = params.position ? this.at(uri, params.position) : [];
    if (method === "textDocument/definition") return symbols.map(location);
    if (method === "textDocument/declaration") {
      const ids = new Set(symbols.map(symbol => symbol.id));
      return symbols.flatMap(symbol => this.symbolsNamed(symbol.name).filter(candidate =>
        this.canonical(candidate).some(target => ids.has(target.id)) && !candidate.definition).map(location));
    }
    if (method === "textDocument/references") return this.references(symbols, Boolean(params.context?.includeDeclaration));
    if (method === "textDocument/hover") return symbols[0] ? { contents: { kind: "markdown", value: `\`\`\`cpp\n${symbols[0].signature}\n\`\`\`` } } : null;
    if (method === "textDocument/symbolInfo") return symbols.map(symbol => ({ name: symbol.name, containerName: symbol.qualifiedName, usr: symbol.id, id: symbol.id }));
    if (method === "textDocument/signatureHelp") return null;
    if (method === "textDocument/prepareCallHierarchy") return symbols.map(symbol => {
      const root = item(symbol);
      if (!symbol.local || symbol.kind !== 13 || symbol.scope.startsWith("macro:")) return root;
      let owner: IndexedSymbol | undefined;
      for (const fn of this.files.get(symbol.uri)?.symbols ?? []) {
        if (callable(fn) && fn.definition && fn.start <= symbol.start && fn.end >= symbol.end &&
            (!owner || fn.start > owner.start)) owner = fn;
      }
      return owner ? { ...root, data: { ...root.data, builtinLocalOwner: item(owner) } } : root;
    });
    if (method === "textDocument/documentHighlight") {
      const file = this.files.get(uri);
      return file ? this.references(symbols, true, file).map(entry => ({ range: entry.range, kind: 1 })) : [];
    }
    if (method === "textDocument/documentSymbol") {
      const file = this.files.get(uri); if (!file) return [];
      return documentOutline(file);
    }
    if (method === "workspace/symbol") {
      const query = String(params.query ?? "").toLocaleLowerCase();
      const matches = [];
      for (const symbol of this.symbols.values()) {
        if (symbol.local || !symbol.name.toLocaleLowerCase().includes(query)) continue;
        matches.push({ name: symbol.name, kind: symbol.kind, location: location(symbol), containerName: symbol.qualifiedName });
        if (params.limit && matches.length >= params.limit) break;
      }
      return matches;
    }
    const root = this.symbols.get(params.item?.data?.builtinSymbolId) ??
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
        if (occurrence.owner !== root.id) continue;
        // Only resolve non-call spellings that could name a function. In particular,
        // do not interpret opaque macro replacement text as a call expression.
        if (!occurrence.call && (root.kind === 14 || occurrence.initializer ||
            !this.symbolsNamed(occurrence.name).some(callable))) continue;
        for (const target of this.resolve(file, occurrence)) {
          if (!callable(target) && !(occurrence.call && target.kind === 14)) continue;
          const group = groups.get(target.id) ?? { to: item(target), fromRanges: [] };
          group.fromRanges.push(occurrence.range); groups.set(target.id, group);
        }
      }
      return [...groups.values()];
    }
    throw new Error(`Built-in Index does not support ${method}`);
  }

  private *occurrencesOf(name: string, onlyFile?: IndexedFile): Iterable<{ file: IndexedFile; occurrence: IndexedOccurrence }> {
    const group = this.occurrences.get(name); if (!group) return;
    if (onlyFile) {
      for (const i of group.get(onlyFile) ?? []) yield { file: onlyFile, occurrence: onlyFile.occurrences[i] };
      return;
    }
    for (const [file, indexes] of group) for (const index of indexes) yield { file, occurrence: file.occurrences[index] };
  }
}
