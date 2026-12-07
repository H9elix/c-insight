import type { IndexedFile } from "./model";

export interface SourceProof { uri: string; hash: string; generation: number }
export type SourceRangeProof = { cInsightSource?: SourceProof };
const proofs = new WeakMap<object, SourceProof>();
export function sourceProof(range: object): SourceProof | undefined { return proofs.get(range) ?? (range as SourceRangeProof).cInsightSource; }
export function copySourceProof(from: object, to: object): void { const proof = sourceProof(from); if (proof) proofs.set(to, proof); }

/** Tag result copies, never immutable disk/overlay model objects. */
export function tagSourceResult(value: any, files: Map<string, IndexedFile>, generation: number, uri?: string, method?: string): any {
  if (Array.isArray(value)) return value.map(item => tagSourceResult(item, files, generation, uri, method));
  if (!value || typeof value !== "object") return value;
  const currentUri = value.uri ?? uri;
  const file = files.get(currentUri);
  const proof = file && { uri: currentUri, hash: file.hash, generation };
  const result: any = {};
  for (const [key, item] of Object.entries(value)) {
    const hint = key === "fromRanges" && method === "callHierarchy/incomingCalls" ? value.from?.uri : currentUri;
    result[key] = tagSourceResult(item, files, generation, hint, method);
  }
  if (proof && value.start && value.end) result.cInsightSource = proof;
  if (proof && value.data?.builtinSymbolId) result.data = { ...result.data, cInsightSource: proof };
  return result;
}
