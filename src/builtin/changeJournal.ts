export interface SourceChange { uri: string; path: string; deleted?: boolean }
export interface SourceChangeBatch { full: boolean; epoch: number; changes: SourceChange[] }

/** Detaching a batch never consumes notifications that arrive while it is processed. */
export class SourceChangeJournal {
  private full = true;
  private epoch = 0;
  private readonly changes = new Map<string, SourceChange>();
  get pending(): boolean { return this.full || this.changes.size > 0; }
  get currentEpoch(): number { return this.epoch; }
  invalidate(): void { this.full = true; this.epoch++; this.changes.clear(); }
  record(change: SourceChange): void {
    if (this.full) return;
    this.changes.set(change.uri, change);
    if (this.changes.size > 10000) this.invalidate();
  }
  take(): SourceChangeBatch {
    const batch = { full: this.full, epoch: this.epoch, changes: [...this.changes.values()] };
    this.full = false; this.changes.clear(); return batch;
  }
  retry(batch: SourceChangeBatch): void {
    if (batch.epoch !== this.epoch) return;
    this.full ||= batch.full;
    for (const change of batch.changes) if (!this.changes.has(change.uri)) this.changes.set(change.uri, change);
  }
}
