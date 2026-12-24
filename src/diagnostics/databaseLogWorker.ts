import { readFileSync, statSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { snapshot, compareDatabase, type DatabaseSnapshot } from "./databaseDiff";

export interface Sample {
  path: string;
  reset: boolean;
  bytes?: Uint8Array;
  mtimeMs?: number;
  ctimeMs?: number;
}

let baseline: { path: string; data: DatabaseSnapshot } | undefined;
function inspect(sample: Sample): string {
  if (sample.reset || sample.path !== baseline?.path) baseline = undefined;
  const before = sample.bytes ? sample : statSync(sample.path);
  const bytes = sample.bytes ?? readFileSync(sample.path);
  const after = statSync(sample.path);
  if (before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.byteLength !== after.size) {
    return "comparison=unknown reason=unstable-file";
  }
  const next = snapshot(bytes, after.mtimeMs, baseline?.data);
  const result = baseline ? compareDatabase(baseline.data, next)
    : `baseline=ready comparison=unknown reason=no-baseline size=${next.size} entries=${next.rows.length}`;
  baseline = {path: sample.path, data: next};
  return result;
}

parentPort?.on("message", (sample: Sample) => {
  try { parentPort!.postMessage(inspect(sample)); }
  catch (error) {
    const reason = error instanceof SyntaxError ? "invalid-json-or-entry" : "read-or-comparison-failed";
    parentPort!.postMessage(`comparison=unknown reason=${reason}`);
  }
});
