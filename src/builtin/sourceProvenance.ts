import type { IndexedFile } from "./model";
import type { QueryGuard } from "./queryGuard";

export interface SourceProof { uri: string; hash: string; generation: number; encoding?: string }
export type SourceRangeProof = { cInsightSource?: SourceProof };
const proofs = new WeakMap<object, SourceProof>();
export function sourceProof(range: object): SourceProof | undefined { return proofs.get(range) ?? (range as SourceRangeProof).cInsightSource; }
export function copySourceProof(from: object, to: object): void { const proof = sourceProof(from); if (proof) proofs.set(to, proof); }

/** Tag result copies, never immutable disk/overlay model objects. */
export function tagSourceResult(value: any, files: Map<string, IndexedFile>, generation: number, uri?: string, method?: string,
  disk?: ReadonlyMap<string, { model: IndexedFile; encoding: string; origin: string }>, guard?: QueryGuard): any {
  if (!value || typeof value !== "object") return value;
  guard?.charge();
  if (Array.isArray(value)) return value.map(item => tagSourceResult(item, files, generation, uri, method, disk, guard));
  const currentUri = value.uri ?? uri;
  const file = files.get(currentUri);
  const entry = file && disk?.get(currentUri);
  // An overlay may have different text and encoding. BOM detection belongs to the editor.
  const encoding = entry && entry.model === file && entry.origin !== "bom" ? entry.encoding : undefined;
  const proof = file && { uri: currentUri, hash: file.hash, generation, encoding };
  const result: any = {};
  for (const [key, item] of Object.entries(value)) {
    const hint = key === "fromRanges" && method === "callHierarchy/incomingCalls" ? value.from?.uri : currentUri;
    result[key] = tagSourceResult(item, files, generation, hint, method, disk, guard);
  }
  if (proof && value.start && value.end) result.cInsightSource = proof;
  if (proof && value.data?.builtinSymbolId) result.data = { ...result.data, cInsightSource: proof };
  return result;
}
