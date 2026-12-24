import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { CompilationDatabaseSelection } from "../clangd/compilationDatabase";
import type { Sample } from "./databaseLogWorker";
import type { InsightLogger, Trace } from "./logger";

interface Job { sample: Sample; trace: Trace }

// Diagnostic-only observer. It never decides which database or notification to use.
export class DatabaseLog {
  private worker?: Worker;
  private active?: string;
  private running?: Job;
  private queued?: Job;
  private batch?: {trace: Trace; count: number};
  private disposed = false;

  constructor(private readonly extensionPath: string, private readonly log: InsightLogger) {}

  get enabled(): boolean { return !this.disposed && this.log.isEnabled("debug"); }

  event(file: string, change: string): void {
    if (!this.enabled) return;
    const trace = this.batch?.trace ?? this.log.trace("CompilationDB", "Watch batch started");
    if (!trace) return;
    const count = (this.batch?.count ?? 0) + 1;
    this.batch = {trace, count};
    trace(() => `event=${change} path=${this.log.file(file)} debounce=${count > 1 ? "reset" : "start"} delayMs=750 count=${count}`);
  }

  takeBatch(file: string, change: string): Trace | undefined {
    const batch = this.batch;
    this.batch = undefined;
    batch?.trace(() => `mergedEvents=${batch.count} finalEvent=${change} path=${this.log.file(file)}`);
    return batch?.trace;
  }

  observe(selected?: CompilationDatabaseSelection, event?: Trace, data?: Pick<Sample, "bytes" | "mtimeMs" | "ctimeMs">): void {
    if (!this.enabled) { this.reset(); return; }
    const reset = this.active !== selected?.path;
    if (!reset && !event) return;
    const trace = event ?? this.log.trace("CompilationDB", "Selection updated");
    if (!trace) return;
    if (reset) {
      trace(() => `previous=${this.active ? this.log.file(this.active) : "none"} selectionChanged=true`);
      this.active = selected?.path;
    }
    if (!selected) {
      trace("active=none comparison=unknown reason=no-database");
      this.stopWorker();
      return;
    }
    trace(() => `active=${this.log.file(selected.path)} source=${selected.source}`);
    const job = {sample: {path: selected.path, reset, ...data}, trace};
    if (this.running) {
      this.queued?.trace("comparison=unknown reason=superseded");
      if (this.queued?.sample.reset) job.sample.reset = true;
      this.queued = job;
    } else this.start(job);
  }

  private start(job: Job): void {
    this.running = job;
    try {
      if (!this.worker) {
        const worker = new Worker(join(this.extensionPath, "dist/databaseLogWorker.js"), {
          resourceLimits: {maxOldGenerationSizeMb: 384},
        });
        this.worker = worker;
        worker.on("message", (line: string) => {
          if (this.worker !== worker) return;
          this.running?.trace(line);
          this.running = undefined;
          const next = this.queued;
          this.queued = undefined;
          if (next) this.start(next);
        });
        const failed = () => { if (worker === this.worker) this.failed(); };
        worker.on("error", failed);
        worker.on("exit", failed);
      }
      const bytes = job.sample.bytes;
      // The normal parser has already decoded this read. Only transfer dedicated buffers.
      this.worker.postMessage(job.sample, bytes && bytes.byteLength > 8192 &&
        bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer ? [bytes.buffer] : []);
    } catch { this.failed(); }
  }

  private failed(): void {
    this.running?.trace("comparison=unknown reason=worker-failed");
    this.queued?.trace("comparison=unknown reason=worker-failed");
    this.stopWorker();
  }

  private stopWorker(): void {
    const worker = this.worker;
    this.worker = this.running = this.queued = undefined;
    if (worker) void worker.terminate().catch(() => {});
  }

  private reset(): void {
    this.batch = undefined;
    this.active = undefined;
    this.stopWorker();
  }

  dispose(): void { this.disposed = true; this.reset(); }
}
