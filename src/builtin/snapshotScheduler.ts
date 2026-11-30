/** One writer, latest pending generation, no foreground query waits for persistence. */
export class SnapshotScheduler<T> {
  private generation = 0;
  private next?: { job: T; generation: number };
  private running?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(private readonly write: (job: T, current: () => boolean) => Promise<void>,
    private readonly changed: () => void, private readonly delay = 750, private readonly failed: (error: unknown) => void = () => {}) {}
  get state(): "idle" | "pending" | "saving" { return this.next ? "pending" : this.running ? "saving" : "idle"; }
  schedule(job: T): void {
    if (this.closed) return;
    this.next = { job, generation: ++this.generation };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.start(); }, this.delay);
    this.changed();
  }
  cancel(): void { this.generation++; this.next = undefined; clearTimeout(this.timer); this.timer = undefined; this.changed(); }
  async flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    while (!this.closed && (this.running || this.next)) {
      if (this.running) await this.running.catch(() => undefined); else await this.start();
    }
  }
  dispose(): void { this.cancel(); this.closed = true; }
  private async start(): Promise<void> {
    if (this.closed || this.running || !this.next) return;
    clearTimeout(this.timer); this.timer = undefined;
    const { job, generation } = this.next; this.next = undefined;
    const running = Promise.resolve().then(() => this.write(job, () => !this.closed && generation === this.generation));
    this.running = running; this.changed();
    try { await running; }
    catch (error) { this.failed(error); }
    finally {
      this.running = undefined; this.changed();
      if (this.next && !this.timer && !this.closed) void this.start();
    }
  }
}
