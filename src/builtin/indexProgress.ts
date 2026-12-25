export type IndexOperation = "build" | "check" | "rebuild" | "incremental";
export type FileOutcome = "parsed" | "reused" | "skipped";

export interface FileProgress {
  phase: "files" | "retrying" | "organizing";
  completed: number;
  total?: number;
  parsed: number;
  reused: number;
  skipped: number;
  /** Draft bytes admitted so far, separate from the last committed index. */
  budget?: { modelBytes: number; maximumBytes: number };
}

export interface BuiltinProgress {
  operation: IndexOperation;
  phase: "loading" | "scanning" | FileProgress["phase"];
  elapsedMs: number;
  files?: FileProgress;
}

export interface BuiltinTimings {
  build?: { operation: "build" | "rebuild"; elapsedMs: number; completedAt: string };
  checkMs?: number;
  incrementalMs?: number;
}

/** Count completed files, not requests sent to the builder or the size of the old index. */
export class FileProgressReporter {
  private readonly counts: FileProgress;
  private sentAt: number;

  constructor(total: number, private readonly send: (value: FileProgress) => void,
    private readonly now = () => performance.now()) {
    this.counts = { phase: "files", completed: 0, total, parsed: 0, reused: 0, skipped: 0 };
    this.sentAt = this.now();
    if (total) this.send({ ...this.counts });
  }

  complete(outcome: FileOutcome): void {
    this.counts.completed++;
    this.counts[outcome]++;
    const now = this.now();
    if (this.counts.completed !== this.counts.total && now - this.sentAt >= 200) {
      this.sentAt = now;
      this.send({ ...this.counts });
    }
  }

  phase(phase: "retrying" | "organizing"): void {
    if (phase === this.counts.phase) return;
    this.counts.phase = phase;
    // Budget recovery may check additional files outside the original batch.
    if (phase === "retrying") this.counts.total = undefined;
    this.sentAt = this.now();
    this.send({ ...this.counts });
  }
}

export function filePercentage(progress: BuiltinProgress): number | undefined {
  const files = progress.files;
  return progress.phase === "files" && files?.total
    ? Math.floor(100 * files.completed / files.total) : undefined;
}

export function showIndexActivity(progress: BuiltinProgress): boolean {
  return progress.operation !== "incremental" || progress.elapsedMs >= 1000;
}

/** Host-only clock. Loading belongs to the first pass, but idle time between requests does not. */
export class BuiltinProgressTracker {
  private serial = 0;
  private active?: { id: number; operation: IndexOperation; started: number; loading: boolean; files?: FileProgress };
  private loadingMs = 0;
  private history: BuiltinTimings = {};
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly changed: () => void,
    private readonly now = () => performance.now(),
    private readonly wallClock = () => new Date(),
  ) {}

  get snapshot(): { progress?: BuiltinProgress; timings: BuiltinTimings } {
    const task = this.active;
    const progress: BuiltinProgress | undefined = task && {
      operation: task.operation, phase: task.loading ? "loading" : task.files?.phase ?? "scanning",
      elapsedMs: Math.round(this.now() - task.started), files: task.files,
    };
    return { progress, timings: this.history };
  }

  start(operation: IndexOperation, loading = false): number {
    clearInterval(this.timer);
    const id = ++this.serial;
    this.active = { id, operation, loading, started: this.now() - this.loadingMs };
    this.loadingMs = 0;
    this.timer = setInterval(this.changed, 1000);
    this.changed();
    return id;
  }

  report(id: number, files: FileProgress): void {
    if (this.active?.id !== id) return;
    this.active.files = files;
    this.changed();
  }

  finish(id: number, success: boolean): void {
    const task = this.active;
    if (!task || task.id !== id) return;
    if (success) {
      const elapsedMs = Math.round(this.now() - task.started);
      const { operation } = task;
      if (task.loading) this.loadingMs = elapsedMs;
      else if (operation === "incremental") this.history = { ...this.history, incrementalMs: elapsedMs };
      else if (operation === "check") this.history = { build: this.history.build, checkMs: elapsedMs };
      else this.history = { build: { operation, elapsedMs, completedAt: this.wallClock().toISOString() } };
    }
    this.stop();
  }

  reset(scopeChanged = false): void {
    this.loadingMs = 0;
    if (scopeChanged) this.history = {};
    if (this.active || scopeChanged) this.stop();
  }

  private stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.active = undefined;
    this.changed();
  }
}
