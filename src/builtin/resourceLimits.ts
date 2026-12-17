/** Heap ceilings do not reserve this amount of memory. */
export const queryHeapLimitMiB = (modelMiB: number): number => Math.max(256, Math.min(2048, modelMiB * 8));
export const builderHeapLimitMiB = (modelMiB: number): number => Math.max(256, Math.min(2048, modelMiB * 4));

export const MiB = 1024 * 1024;
export const workspaceMaxMiB = { maximumIndexSize: 1024, maximumFileSize: 16 };
export type SizeSetting = keyof typeof workspaceMaxMiB;

/** Leave one fifth free, in 16 MiB steps. No estimate for files without a measured model. */
export function suggestedBudgetMiB(used: number, omitted: number): number | undefined {
  return omitted > 0 ? Math.ceil((used + omitted) * 5 / (4 * 16 * MiB)) * 16 : undefined;
}

export function fileLimit(defaultBytes: number, approvedBytes?: number): number {
  return Math.max(defaultBytes, approvedBytes ?? 0);
}

export function assertRebuildHeadroom(stats: { total_available_size: number; heap_size_limit: number }): void {
  const reserve = Math.max(32 * 1024 * 1024, Math.min(128 * 1024 * 1024, stats.heap_size_limit / 16));
  if (stats.total_available_size < reserve) {
    throw new Error("Insufficient JavaScript heap headroom for a transactional rebuild. The previous index was retained; reduce the indexed scope and retry.");
  }
}
