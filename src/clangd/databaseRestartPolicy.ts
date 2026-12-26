import { createHash } from "node:crypto";
import type { CompilationDatabaseEntry } from "../diagnostics/projectDiagnosticsModel";

/** No path = confirmed absence. A path without a digest = unreadable or incomplete. */
export interface DatabaseVersion { path?: string; digest?: string }

// Work on the array before diagnostics keeps one entry per file. Stream fixed-order
// fields into a single digest: no copy of the database is retained between reads.
export function commandDigest(entries: CompilationDatabaseEntry[]): string | undefined {
  const hash = createHash("sha256");
  for (const entry of entries) {
    if (!entry || typeof entry.file !== "string" || !entry.file ||
        typeof entry.directory !== "string" || !entry.directory) return;
    const { command, arguments: args } = entry;
    if (args !== undefined && (!Array.isArray(args) || !args.length ||
        !args.every(arg => typeof arg === "string"))) return;
    if (command !== undefined && (typeof command !== "string" || !command.trim())) return;
    if (!command && !args) return;
    hash.update(JSON.stringify([entry.directory, entry.file, command, args]));
  }
  return hash.digest("hex");
}

export function sameDatabase(a: DatabaseVersion, b: DatabaseVersion): boolean {
  return a.path === b.path && a.digest === b.digest;
}

export function databaseChange(loaded: DatabaseVersion | undefined, next: DatabaseVersion) {
  if (next.path && !next.digest) return "invalid";
  if (!loaded || (loaded.path && !loaded.digest)) return "unknown";
  if (sameDatabase(loaded, next)) return "unchanged";
  if (!next.path) return "deleted";
  return loaded.path ? "changed" : "created";
}

export const DATABASE_DEBOUNCE = 750;
export const DATABASE_STABILITY = 5_000;
export const AUTO_RESTART_INTERVAL = 60_000;

export function idleSeconds(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? Math.max(5, Math.min(300, value)) : 15;
}

/** Deadlines run in parallel; an edit never starts a restart request. */
export function restartDeadline(lastWrite: number, lastEdit: number, lastAutomatic: number, idle: number): number {
  return Math.max(lastWrite + DATABASE_STABILITY, lastEdit + idle * 1000, lastAutomatic + AUTO_RESTART_INTERVAL);
}
