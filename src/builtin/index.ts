import { CompletionIndex, type CompletionContext, type Suggestions } from "./completion";
import { classifyTokens, type TokenRequest } from "./semanticTokens";
import { QueryCancelled, QueryGuard } from "./queryGuard";
import type { IndexedFile, IndexedOccurrence, IndexedSymbol, SourcePosition, SourceRange } from "./model";

// An index into file.occurrences for a single use, otherwise indexes in source order.
type Positions = number | readonly number[];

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
  private guard?: QueryGuard;

  /** Index queries are synchronous. Never share work counters across requests. */
  guarded<T>(guard: QueryGuard, request: () => T): T {
    const previous = this.guard;
    this.guard = guard;
    try { guard.charge(); return request(); }
    finally { this.guard = previous; }
  }

  clearQueryCaches(): void {
    this.nameCache.clear();
    this.resolutions.clear();
    this.memberResolutions.clear();
  }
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
  private readonly names = new Map<string, Map<string, readonly IndexedSymbol[]>>();
  private readonly nameCache = new Map<string, IndexedSymbol[]>();
  private readonly fileNames = new Map<string, ReadonlyMap<string, readonly IndexedSymbol[]>>();
  private readonly scopeMaps = new WeakMap<IndexedFile, Map<string, IndexedFile["scopes"][number]>>();
  private readonly memberResolutions = new Map<string, IndexedSymbol[]>();
  private readonly occurrences = new Map<string, Map<IndexedFile, Positions>>();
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
    for (const symbol of file.symbols) {
      this.symbols.set(symbol.id, symbol);
      this.completions.change(symbol, true);
      const matches = local.get(symbol.name);
      if (matches) matches.push(symbol);
      else local.set(symbol.name, [symbol]);
    }
    for (const [name, matches] of local) {
      // Publish the same tight array to both lookups, retaining declaration order.
      const symbols = matches.length === 1 ? matches : matches.slice();
      if (symbols !== matches) local.set(name, symbols);
      let group = this.names.get(name);
      if (!group) {
        group = new Map();
        this.names.set(name, group);
      }
      group.set(file.uri, symbols);
      this.nameCache.delete(name);
    }
    this.fileNames.set(file.uri, local);
    this.addOccurrences(file);
    this.recoveryFileCount += Number(file.errors > 0);
  }

  private addOccurrences(file: IndexedFile): void {
    const positions = new Map<string, number | number[]>();
    for (let i = 0; i < file.occurrences.length; i++) {
      const name = file.occurrences[i].name;
      const previous = positions.get(name);
      if (previous === undefined) positions.set(name, i);
      else if (typeof previous === "number") positions.set(name, [previous, i]);
      else previous.push(i);
    }
    for (const [name, indexes] of positions) {
      let group = this.occurrences.get(name);
      if (!group) {
        group = new Map();
        this.occurrences.set(name, group);
      }
      // Only arrays grown with push can retain spare capacity.
      group.set(file, typeof indexes !== "number" && indexes.length > 2 ? indexes.slice() : indexes);
    }
    this.occurrenceNames.set(file, [...positions.keys()]);
    this.occurrenceCount += file.occurrences.length;
  }

  private symbolsNamed(name: string): IndexedSymbol[] {
    let result = this.nameCache.get(name);
    if (!result) {
      result = [];
      for (const group of this.names.get(name)?.values() ?? []) {
        this.guard?.charge(group.length);
        for (const symbol of group) result.push(symbol);
      }
      if (this.nameCache.size >= 4096) this.nameCache.clear();
      this.nameCache.set(name, result);
    } else this.guard?.charge(result.length);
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

  private canonicalSet(symbols: IndexedSymbol[]): IndexedSymbol[] {
    if (symbols.length < 2) return symbols.length ? this.canonical(symbols[0]) : [];
    const out = new Set<IndexedSymbol>();
    const expanded = new Set<string>();
    for (const symbol of symbols) {
      if (symbol.local || symbol.definition) { out.add(symbol); continue; }
      // Equal declaration lookup keys share definitions, but declarations with
      // no definition still represent distinct source locations.
      const key = JSON.stringify([symbol.qualifiedName, callable(symbol) ? 12 : symbol.kind, !!symbol.fileLocal, symbol.uri]);
      if (expanded.has(key)) continue;
      const targets = this.canonical(symbol);
      if (targets[0] !== symbol) expanded.add(key);
      for (const target of targets) out.add(target);
    }
    return [...out];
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
    while (current) {
      if (ancestors.length >= scopes.size + 1) return [];
      ancestors.push(current); current = scopes.get(current)?.parent;
    }
    for (const ancestor of ancestors) {
      const matches = this.fileNames.get(file.uri)?.get(occurrence.name) ?? [];
      this.guard?.charge(matches.length + 1);
      const local = matches.filter(symbol => symbol.scope === ancestor &&
        (!symbol.local || symbol.nameStart <= occurrence.start));
      if (local.length) return this.canonicalSet(local);
    }
    const container = ancestors.map(scope => scopes.get(scope)?.container).find(Boolean);
    const namespace = container ? this.symbols.get(container)?.qualifiedName : undefined;
    const global = this.symbolsNamed(occurrence.name).filter(symbol => !symbol.local && (!symbol.fileLocal || symbol.uri === file.uri) &&
      symbol.kind !== 8 && (!occurrence.qualifier || symbol.qualifiedName === `${occurrence.qualifier}::${occurrence.name}`));
    const qualified = namespace ? global.filter(symbol => symbol.qualifiedName === `${namespace}::${occurrence.name}`) : [];
    return this.canonicalSet(qualified.length ? qualified : global);
  }

  private members(type: string | undefined, name: string): IndexedSymbol[] {
    if (!type) return [];
    const cacheKey = `${type}:${name}`;
    const cached = this.memberResolutions.get(cacheKey);
    if (cached) { this.guard?.charge(cached.length); return cached; }
    const seen = new Map<string, number>();
    const containers = new Set<string>();
    const visit = (current: string, depth: number) => {
      // A shorter path may still reach an alias beyond the earlier depth limit.
      if (depth > 8 || (seen.get(current) ?? Infinity) <= depth) return;
      seen.set(current, depth);
      for (const owner of this.symbolsNamed(current.split("::").at(-1)!)) {
        if (!types.has(owner.kind) || current.includes("::") && owner.qualifiedName !== current) continue;
        containers.add(owner.id);
        if (owner.kind === 26 && owner.typeName && owner.typeName !== owner.name) visit(owner.typeName, depth + 1);
      }
    };
    visit(type, 0);
    const result = this.symbolsNamed(name).filter(s => s.container && containers.has(s.container));
    if (this.memberResolutions.size >= 10000) this.memberResolutions.clear();
    this.memberResolutions.set(cacheKey, result);
    return result;
  }

  private memberStep(owners: IndexedSymbol[], name: string): IndexedSymbol[] {
    this.guard?.charge(owners.length + 1);
    // Members depend on the type, not on how many paths led to that type.
    const receiverTypes = new Set(owners.map(owner => owner.typeName));
    const result = new Set<IndexedSymbol>();
    for (const type of receiverTypes) {
      for (const member of this.members(type, name)) result.add(member);
    }
    return [...result];
  }

  private resolve(file: IndexedFile, occurrence: IndexedOccurrence): IndexedSymbol[] {
    const key = `${file.uri}:${occurrence.start}`;
    this.guard?.charge();
    const cached = this.resolutions.get(key);
    if (cached) { this.guard?.charge(cached.length); return cached; }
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
      for (const field of fields) owners = this.memberStep(owners, field);
      result = this.memberStep(owners, occurrence.name);
      // Preserve ambiguous candidates; never claim a spelling-only fallback is
      // a proven same-instance/type relation.
      if (!result.length) result = this.symbolsNamed(occurrence.name).filter(symbol => symbol.kind === 8 || symbol.kind === 6);
    } else result = this.lexical(file, occurrence);
    if (this.resolutions.size >= 50000) this.resolutions.clear();
    this.resolutions.set(key, result);
    return result;
  }

  private at(uri: string, position: SourcePosition): IndexedSymbol[] {
    const file = this.files.get(uri); if (!file) return [];
    const declaration = file.symbols.filter(symbol => contains(symbol.selectionRange, position));
    if (declaration.length) return this.canonicalSet(declaration);
    const occurrence = file.occurrences.find(occurrence => contains(occurrence.range, position));
    return occurrence ? this.resolve(file, occurrence) : [];
  }

  private references(symbols: IndexedSymbol[], includeDeclaration: boolean, onlyFile?: IndexedFile) {
    const ids = new Set(this.canonicalSet(symbols).map(symbol => symbol.id));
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

  semanticTokens(uri: string, request: TokenRequest = {}, guard = new QueryGuard(undefined, request.cancelled)): Uint32Array | undefined {
    const file = this.files.get(uri);
    if (!file) return;
    try {
      return this.guarded(guard, () => classifyTokens(file, request, use => this.resolve(file, use),
        name => this.symbolsNamed(name), guard));
    } catch (error) {
      if (error instanceof QueryCancelled) return;
      throw error;
    }
  }

  query(method: string, params: any): unknown {
    const uri: string = params.textDocument?.uri;
    const symbols = params.position ? this.at(uri, params.position) : [];
    if (method === "textDocument/definition") return symbols.map(location);
    if (method === "textDocument/declaration") {
      const ids = new Set(symbols.map(symbol => symbol.id));
      return [...new Set(symbols.map(s => s.name))].flatMap(name => this.symbolsNamed(name).filter(candidate =>
        !candidate.definition && this.canonical(candidate).some(target => ids.has(target.id))).map(location));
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
        this.guard?.charge();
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
        this.guard?.charge();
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
    const entries = onlyFile ? [[onlyFile, group.get(onlyFile)] as const] : group;
    for (const [file, indexes] of entries) {
      if (indexes === undefined) continue;
      if (typeof indexes === "number") yield { file, occurrence: file.occurrences[indexes] };
      else for (const i of indexes) yield { file, occurrence: file.occurrences[i] };
    }
  }
}
