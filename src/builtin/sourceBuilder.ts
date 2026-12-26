import { parentPort, workerData } from "node:worker_threads";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { BuiltinParser } from "./parser";
import { checkHeap } from "./heapProtection";
import { QueryLimit } from "./queryGuard";
import { functionValueSites } from "../callHierarchy/functionValueSites";
import { packFile, type PackedFile } from "./codec";
import { decodeSource, encodingFingerprint, SourceDecodingError, type SourceEncodingPolicy, type DecodedSource } from "./sourceEncoding";
import type { BuiltinSkippedFile, BuiltinSkipReason } from "./model";
export { SourceParserClient as SourceBuilder } from "./sourceParserClient";

export interface SourceFile { uri: string; path: string; encodingPolicy?: SourceEncodingPolicy; approvedBytes?: number }
export interface SourceMetadata { mtime: number; ctime: number; size: number; modelBytes: number; encodingPolicy: string; encoding: string; origin: DecodedSource["origin"]; fallback: boolean }
export type PreparedSource = { kind: "reuse" } | { kind: "entry"; metadata: SourceMetadata; model?: PackedFile }
  | ({ kind: "skip" } & Omit<BuiltinSkippedFile, "uri" | "modelBytes">);
export interface PreviousSource extends SourceMetadata { hash: string }


export function installSourceBuilder(): void {
  const parser = new BuiltinParser();
  let pending: Promise<unknown> = Promise.resolve();
  parentPort?.on("message", message => {
    pending = pending.then(async () => {
      try {
        checkHeap();
        const result = message.method === "initialize" ? await parser.initialize(message.params.assets)
          : message.method === "functionValues" ? functionValueSites(parser.syntax(message.params.uri, message.params.text).tree.rootNode, message.params.offset)
          : message.method === "declarations" ? parser.declarations(message.params.uri, message.params.text)
          : await prepareFile(parser, message.params);
        parentPort?.postMessage({ id: message.id, result });
      } catch (error) { parentPort?.postMessage({ id: message.id, error: String(error), guarded: error instanceof QueryLimit }); }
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
    checkHeap();
    return { kind: "entry", model, metadata: { mtime: info.mtimeMs, ctime: info.ctimeMs, size: info.size,
      modelBytes: model ? Buffer.byteLength(JSON.stringify(model)) : previous!.modelBytes, encodingPolicy: policy,
      encoding: decoded.encoding, origin: decoded.origin, fallback: decoded.fallback } };
  } catch (error) {
    if (error instanceof QueryLimit) throw error;
    return { kind: "skip", reason: error instanceof SourceDecodingError ? error.reason : reason, size,
      canTryGB18030: error instanceof SourceDecodingError && error.canTryGB18030, warning: String(error).slice(0, 512) };
  }
}

export const isSourceBuilder = workerData?.cInsightSourceBuilder === true;
