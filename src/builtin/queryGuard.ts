/** Count visits rather than distinct matches: repeatedly scanning the same
 * overload set is expensive even when very few candidates survive. */
export class QueryLimit extends Error {
  constructor(readonly kind: "token" | "work" | "heap") {
    super(kind === "heap" ? "Insufficient JavaScript heap headroom" : "Built-in query work limit reached");
  }
}

export class QueryGuard {
  private work = 0;
  private nextCheck = 0;
  private tokenStart?: number;
  skipped = 0;
  constructor(
    private readonly check: () => void = () => {},
    private readonly cancelled?: Int32Array,
    private readonly tokenLimit = 100_000,
    private readonly totalLimit = 64_000_000,
  ) {}

  charge(count = 1): void {
    this.work += count;
    if (this.work >= this.nextCheck) {
      this.nextCheck = this.work + 8192;
      if (this.cancelled && Atomics.load(this.cancelled, 0)) throw new QueryCancelled();
      this.check();
    }
    if (this.work > this.totalLimit) throw new QueryLimit("work");
    if (this.tokenStart !== undefined && this.work - this.tokenStart > this.tokenLimit) throw new QueryLimit("token");
  }

  token<T>(classify: () => T): T | undefined {
    this.tokenStart = this.work;
    try { this.charge(); return classify(); }
    catch (error) {
      if (!(error instanceof QueryLimit) || error.kind !== "token") throw error;
      this.skipped++;
      return undefined;
    } finally { this.tokenStart = undefined; }
  }
}

export class QueryCancelled extends Error {}
