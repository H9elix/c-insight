import type { IndexedFile, IndexedSymbol } from "./model";

export interface CompletionContext { offset: number; prefix: string; member?: string[]; qualifier?: string }
export interface Suggestion { name: string; kind: number; signature: string; uri?: string }
export interface Suggestions { items: Suggestion[]; incomplete: boolean }
const limit = 200;
const common = "auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while";
const keywords = {
  c: (common + " restrict _Bool _Atomic _Static_assert").split(" "),
  cpp: (common + " alignas alignof bool catch class constexpr consteval constinit delete explicit false final friend mutable namespace new noexcept nullptr operator override private protected public static_assert template this throw true try typename using virtual").split(" "),
};

function key(symbol: IndexedSymbol): string {
  if (symbol.kind !== 12 && symbol.kind !== 6) return symbol.qualifiedName;
  // Ignore parameter names for simple prototypes; retain distinct overloads.
  const signature = symbol.signature.slice(symbol.signature.indexOf("(")).replace(/;$/, "")
    .replace(/\b(?!const\b|unsigned\b|signed\b|long\b|short\b|struct\b|enum\b)(\w+)([\s*&]+)\w+(?=\s*[,)])/g, "$1$2")
    .replace(/\s+/g, "");
  return symbol.qualifiedName + signature;
}

function exported(symbol: IndexedSymbol): boolean {
  return !symbol.local && !symbol.fileLocal && (!symbol.container || symbol.kind === 22) &&
    (symbol.qualifiedName === symbol.name || symbol.kind === 22);
}

function prefixes(name: string): string[] {
  const lower = name.toLowerCase();
  // Ctrl+Space can explicitly request suggestions without a prefix.
  return [0, 1, 3, 6].filter(n => n <= lower.length).map(n => lower.slice(0, n));
}

/** Only exported names need project-wide lookup. File edits touch just their own buckets. */
export class CompletionIndex {
  private readonly buckets = new Map<string, Set<IndexedSymbol>>();
  clear(): void { this.buckets.clear(); }

  change(symbol: IndexedSymbol, add: boolean): void {
    if (!exported(symbol)) return;
    for (const prefix of prefixes(symbol.name)) {
      const bucket = this.buckets.get(prefix);
      if (add) {
        if (bucket) bucket.add(symbol);
        else this.buckets.set(prefix, new Set([symbol]));
      } else {
        bucket?.delete(symbol);
        if (!bucket?.size) this.buckets.delete(prefix);
      }
    }
  }

  complete(file: IndexedFile, context: CompletionContext, members?: IndexedSymbol[]): Suggestions {
    const { offset, prefix } = context;
    const lower = prefix.toLowerCase();
    const scopes = members ? [] : file.scopes.filter(scope => scope.start <= offset && offset <= scope.end).reverse();
    const depth = new Map(scopes.map((scope, rank) => [scope.id, rank]));
    const nearby = (members ?? file.symbols).filter(symbol =>
      (members || depth.has(symbol.scope) || symbol.kind === 22 && !symbol.local) && (!symbol.local || symbol.nameStart < offset - prefix.length)
      && symbol.name.toLowerCase().startsWith(lower));
    const rank = (symbol: IndexedSymbol) => depth.get(symbol.scope) ?? scopes.length;
    nearby.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const hidden = new Set<string>();
    const seen = new Set<string>();
    const items: Suggestion[] = [];
    const accept = (s: IndexedSymbol) => {
      if (hidden.has(s.name)) return;
      const id = key(s);
      if (seen.has(id)) return;
      seen.add(id);
      if (s.local) hidden.add(s.name);
      items.push({ name: s.name, kind: s.kind, signature: s.signature, uri: s.uri });
    };
    for (const symbol of nearby) {
      accept(symbol);
      if (items.length > limit) break;
    }
    if (members) return { items: items.slice(0, limit), incomplete: items.length > limit };
    const bucket = this.buckets.get(prefixes(prefix).at(-1) ?? "");
    if (bucket) for (const symbol of bucket) {
      if (items.length > limit) break;
      if (symbol.uri !== file.uri && symbol.name.toLowerCase().startsWith(lower)) accept(symbol);
    }
    for (const name of keywords[file.language]) {
      if (name.startsWith(lower)) items.push({ name, kind: 0, signature: name });
    }
    return { items: items.slice(0, limit), incomplete: !prefix || items.length > limit };
  }
}
