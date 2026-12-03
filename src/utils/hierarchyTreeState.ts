export class HierarchyTreeState {
  private readonly seen = new Map<string, number>();
  private count = 0;

  get loadedNodes(): number {
    return this.count;
  }

  reset(): void {
    this.clearSeen();
    this.count = 0;
  }

  clearSeen(): void {
    this.seen.clear();
  }

  record(key: string, recursive: boolean): { duplicate: boolean } {
    const duplicate = this.observe(key, recursive);
    this.consume();
    return { duplicate };
  }

  observe(key: string, recursive: boolean): boolean {
    const duplicate = !recursive && this.seen.has(key);
    this.seen.set(key, (this.seen.get(key) ?? 0) + 1);
    return duplicate;
  }

  /** Release exactly one loaded branch's contribution before replacing it. */
  release(count: number, keys: readonly string[]): void {
    this.count = Math.max(0, this.count - Math.max(0, count));
    for (const key of keys) {
      const remaining = (this.seen.get(key) ?? 0) - 1;
      if (remaining > 0) this.seen.set(key, remaining);
      else this.seen.delete(key);
    }
  }

  consume(count = 1): void {
    this.count += Math.max(0, count);
  }

  atLimit(maximumNodes: number): boolean {
    return this.count >= maximumNodes;
  }

  remaining(maximumNodes: number): number {
    return Math.max(0, maximumNodes - this.count);
  }
}
