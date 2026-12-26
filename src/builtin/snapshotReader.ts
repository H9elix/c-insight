import { createReadStream } from "node:fs";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { unpackFile, type PackedFile } from "./codec";
import type { IndexedFile } from "./model";
import type { SourceMetadata } from "./sourceBuilder";
import { MiB } from "./resourceLimits";
import { checkHeap } from "./heapProtection";

export type SnapshotEntry = [string, SourceMetadata & { model: IndexedFile }];
export interface Snapshot { schema: string; key: string; files: SnapshotEntry[] }

// The per-file envelope duplicates the URI and stores timestamps, codec policy
// and other metadata. Bound the transport separately from the actual models.
export const snapshotReadLimit = (budget: number) => budget * 4 + MiB;

/** Read the existing compact JSON, one [uri, entry] at a time. Never materialize
 * the entire decompressed snapshot as a single Buffer or JavaScript string. */
export async function readSnapshot(file: string, budget: number,
  accepts: (schema: string, key: string) => boolean): Promise<Snapshot> {
  const limit = snapshotReadLimit(budget);
  const files: SnapshotEntry[] = [];
  const decoder = new TextDecoder("utf8", { fatal: true });
  let total = 0, models = 0;
  let header: { schema: string; key: string } | undefined;
  let depth = 0, quoted = false, escaped = false, ended = false, partial = "";
  function append(row: string) {
    checkHeap();
    const [uri, entry] = JSON.parse(row) as [string, SourceMetadata & { model: PackedFile }];
    if (typeof uri !== "string" || entry.model.uri !== uri) throw new Error("Invalid snapshot entry");
    // The serialized byte count on disk is not a trusted limit.
    const modelBytes = Buffer.byteLength(JSON.stringify(entry.model));
    models += modelBytes;
    if (models > budget) throw new Error("Snapshot exceeds the model budget");
    files.push([uri, { ...entry, modelBytes, model: unpackFile(entry.model) }]);
  }
  function consume(bytes: Buffer) {
    checkHeap();
    total += bytes.length;
    if (total > limit) throw new Error("Oversized index snapshot");
    const chunk = decoder.decode(bytes, { stream: true });
    let start = 0;
    // Only unquoted array delimiters frame records. Parse each record with
    // JSON.parse so brackets in strings and nested occurrence rows are safe.
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (escaped) { escaped = false; continue; }
      if (quoted && c === "\\") { escaped = true; continue; }
      if (c === '"') { quoted = !quoted; continue; }
      if (quoted || ended) continue;
      if (c === "[") {
        if (++depth !== 1) continue;
        const prefix = JSON.parse(partial + chunk.slice(start, i) + "[]}");
        if (!Array.isArray(prefix.files) || typeof prefix.key !== "string" ||
            typeof prefix.schema !== "string") throw new Error("Invalid snapshot header");
        if (!accepts(prefix.schema, prefix.key)) throw new Error("Incompatible index snapshot");
        header = prefix;
      } else if (depth === 1 && (c === "," || c === "]")) {
        const row = partial + chunk.slice(start, i);
        if (row || files.length || c === ",") append(row);
        ended = c === "]";
      } else {
        if (c === "]") depth--;
        continue;
      }
      partial = "";
      start = i + 1;
    }
    partial += chunk.slice(start);
  }

  // On Node 22, leaving a gunzip async iterator on a parse/heap error can
  // abort the pipeline before it reports that error. Pass the original error
  // to the sink so SnapshotCache can distinguish heap pressure from bad data.
  const sink = new Writable({
    write(bytes: Buffer, _encoding, done) {
      try {
        consume(bytes);
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      done();
    },
  });
  await pipeline(createReadStream(file), createGunzip({ chunkSize: 64 * 1024 }), sink);
  if (!header || !ended || (partial + decoder.decode()).trim() !== "}") throw new Error("Incomplete index snapshot");
  return { ...header, files };
}
