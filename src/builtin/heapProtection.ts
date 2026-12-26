import { getHeapStatistics } from "node:v8";
import { MiB } from "./resourceLimits";
import { QueryLimit } from "./queryGuard";

type Heap = Pick<ReturnType<typeof getHeapStatistics>, "used_heap_size" | "heap_size_limit" | "total_available_size">;

// V8's heap limit includes young space. This is a guard band for the next
// chunk, not an estimate of physical RAM, model size, or a guaranteed catch.
export function checkHeap(release?: () => void, heap: Heap = getHeapStatistics()) {
  const reserve = Math.max(32 * MiB, Math.min(256 * MiB, heap.heap_size_limit / 9));
  if (heap.total_available_size < reserve * 1.5) release?.();
  if (heap.total_available_size < reserve) throw new QueryLimit("heap");
}

export function heapSample() {
  const heap = getHeapStatistics();
  return { used: heap.used_heap_size, limit: heap.heap_size_limit };
}
