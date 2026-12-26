import { Worker } from "node:worker_threads";
import { builderHeapLimitMiB } from "./resourceLimits";
import { QueryLimit } from "./queryGuard";
import type { SourceFile, PreparedSource, PreviousSource } from "./sourceBuilder";
import type { IndexedFile } from "./model";
import type { FunctionValueSite } from "../callHierarchy/functionValueSites";

/** This worker never owns a query index. */
export class SourceParserClient {
  private readonly worker: Worker;
  private id = 0;
  private failure?: Error;
  private readonly pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  private readonly ready: Promise<unknown>;
  constructor(entrypoint: string, assets: string, maximumBytes: number) {
    this.worker = new Worker(entrypoint, { workerData: { cInsightSourceBuilder: true },
      resourceLimits: { maxOldGenerationSizeMb: builderHeapLimitMiB(maximumBytes / 1024 / 1024) } });
    this.worker.on("message", message => {
      const observer = this.pending.get(message.id); this.pending.delete(message.id);
      if (message.error) observer?.reject(message.guarded ? new QueryLimit("heap") : new Error(message.error));
      else observer?.resolve(message.result);
    });
    const failed = (error: Error) => { this.failure = error; for (const observer of this.pending.values()) observer.reject(error); this.pending.clear(); };
    this.worker.on("error", failed);
    this.worker.on("exit", code => failed(new Error(`Source builder exited (${code})`)));
    this.ready = this.send("initialize", { assets });
    void this.ready.catch(() => undefined);
  }
  async prepare(file: SourceFile, previous: PreviousSource | undefined, maximumFileSize: number, notified: boolean): Promise<PreparedSource> {
    await this.ready; return this.send("prepare", { file, previous, maximumFileSize, notified });
  }
  async declarations(uri: string, text: string): Promise<Pick<IndexedFile, "uri" | "symbols">> {
    await this.ready; return this.send("declarations", { uri, text });
  }
  async functionValues(uri: string, text: string, offset: number): Promise<FunctionValueSite[] | undefined> {
    await this.ready; return this.send("functionValues", { uri, text, offset });
  }
  dispose(): void { for (const observer of this.pending.values()) observer.reject(new Error("Source build superseded")); this.pending.clear(); void this.worker.terminate(); }
  private send(method: string, params: unknown): Promise<any> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, method, params }); });
  }
}
