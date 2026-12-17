import { parentPort, Worker, workerData } from "node:worker_threads";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { BuiltinParser } from "./parser";
import { packFile, type PackedFile } from "./codec";
import { decodeSource, encodingFingerprint, SourceDecodingError, type SourceEncodingPolicy, type DecodedSource } from "./sourceEncoding";
import type { BuiltinSkipReason } from "./model";
import { builderHeapLimitMiB } from "./resourceLimits";

export interface SourceFile { uri: string; path: string; encodingPolicy?: SourceEncodingPolicy; approvedBytes?: number }
export interface SourceMetadata { mtime: number; ctime: number; size: number; modelBytes: number; encodingPolicy: string; encoding: string; origin: DecodedSource["origin"]; fallback: boolean }
export type PreparedSource = { kind: "reuse" } | { kind: "entry"; metadata: SourceMetadata; model?: PackedFile } | { kind: "skip"; reason: BuiltinSkipReason; size?: number; warning?: string };
interface PreviousSource extends SourceMetadata { hash: string }

/** One outstanding file at a time bounds transport; this worker never owns a query index. */
export class SourceBuilder {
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
      if (message.error) observer?.reject(new Error(message.error)); else observer?.resolve(message.result);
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
  dispose(): void { for (const observer of this.pending.values()) observer.reject(new Error("Source build superseded")); this.pending.clear(); void this.worker.terminate(); }
  private send(method: string, params: unknown): Promise<any> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, method, params }); });
  }
}

export function installSourceBuilder(): void {
  const parser = new BuiltinParser();
  let pending: Promise<unknown> = Promise.resolve();
  parentPort?.on("message", message => {
    pending = pending.then(async () => {
      try {
        const result = message.method === "initialize" ? await parser.initialize(message.params.assets) : await prepareFile(parser, message.params);
        parentPort?.postMessage({ id: message.id, result });
      } catch (error) { parentPort?.postMessage({ id: message.id, error: String(error) }); }
    });
  });
}

async function prepareFile(parser: BuiltinParser, params: { file: SourceFile; previous?: PreviousSource; maximumFileSize: number; notified: boolean }): Promise<PreparedSource> {
  const { file, previous } = params;
  let reason: BuiltinSkipReason = "read";
  let size: number | undefined;
  try {
    const info = await stat(file.path);
    if (!info.isFile()) return { kind: "skip", reason: "read" };
    size = info.size;
    if (size > params.maximumFileSize) return { kind: "skip", reason: "size", size };
    const policy = encodingFingerprint(file.encodingPolicy);
    const sameMetadata = previous && previous.mtime === info.mtimeMs && previous.ctime === info.ctimeMs && previous.size === info.size;
    if (sameMetadata && previous.encodingPolicy === policy && !params.notified) return { kind: "reuse" };
    const decoded = decodeSource(await readFile(file.path), file.encodingPolicy);
    const hash = createHash("sha256").update(decoded.text).digest("hex");
    const same = previous?.hash === hash;
    if (same && sameMetadata && previous.encodingPolicy === policy) return { kind: "reuse" };
    reason = "parse";
    const model = same ? undefined : packFile(parser.parse(file.uri, decoded.text));
    return { kind: "entry", model, metadata: { mtime: info.mtimeMs, ctime: info.ctimeMs, size: info.size,
      modelBytes: model ? Buffer.byteLength(JSON.stringify(model)) : previous!.modelBytes, encodingPolicy: policy,
      encoding: decoded.encoding, origin: decoded.origin, fallback: decoded.fallback } };
  } catch (error) { return { kind: "skip", reason: error instanceof SourceDecodingError ? error.reason : reason, size, warning: String(error).slice(0, 512) }; }
}

export const isSourceBuilder = workerData?.cInsightSourceBuilder === true;
