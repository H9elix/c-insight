import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { shellSplit } from "../includeHierarchy/includeModel";
import type { CompilationDatabaseEntry } from "./projectDiagnosticsModel";

interface Row { file: string; value: string }
export interface DatabaseSnapshot {
  digest: string;
  rows: Row[];
  size: number;
  mtimeMs: number;
}

// Compare the array before Project Diagnostics selects one command per file. Preserve
// duplicate translation units, flag order, and "command" vs "arguments" differences.
export function snapshot(bytes: Uint8Array, mtimeMs: number, previous?: DatabaseSnapshot): DatabaseSnapshot {
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (previous?.digest === digest) return {...previous, mtimeMs};
  const entries = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"));
  if (!Array.isArray(entries)) throw new SyntaxError();
  const rows = entries.map(entry => {
    if (!entry || typeof entry.directory !== "string" || typeof entry.file !== "string" ||
        (typeof entry.command !== "string" && !(Array.isArray(entry.arguments) &&
          entry.arguments.every((arg: unknown) => typeof arg === "string")))) throw new SyntaxError();
    return {
      file: resolve(entry.directory, entry.file),
      value: JSON.stringify(entry, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value),
    };
  });
  return {digest, rows, size: bytes.byteLength, mtimeMs};
}

function groups(entry: CompilationDatabaseEntry): Record<string, string[]> {
  const [compiler, ...args] = entry.arguments ?? shellSplit(entry.command ?? "");
  const result: Record<string, string[]> = {compiler: [compiler], directory: [entry.directory], defines: [], includes: [], other: []};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const list = /^-(D|U)/.test(arg) ? result.defines
      : /^-(I|isystem|iquote|include)/.test(arg) ? result.includes : result.other;
    list.push(arg);
    if (/^-(D|U|I|isystem|iquote|include)$/.test(arg) && i + 1 < args.length) list.push(args[++i]);
  }
  return result;
}

function groupByFile(rows: Row[]): Map<string, string[]> {
  const files = new Map<string, string[]>();
  for (const {file, value} of rows) {
    const list = files.get(file);
    if (list) list.push(value); else files.set(file, [value]);
  }
  return files;
}

function unmatched(left: string[], right: string[]): string[] {
  const counts = new Map<string, number>();
  for (const row of right) counts.set(row, (counts.get(row) ?? 0) + 1);
  return left.filter(row => {
    const count = counts.get(row);
    if (!count) return true;
    counts.set(row, count - 1);
    return false;
  });
}

export function compareDatabase(before: DatabaseSnapshot, after: DatabaseSnapshot): string {
  const changed = before.rows !== after.rows && (before.rows.length !== after.rows.length ||
    before.rows.some((row, i) => row.value !== after.rows[i].value));
  const summary = `mtimeChanged=${before.mtimeMs !== after.mtimeMs} size=${before.size}->${after.size}` +
    ` contentChanged=${before.digest !== after.digest} entriesChanged=${changed} entries=${before.rows.length}->${after.rows.length}`;
  if (!changed) return summary;
  const oldFiles = groupByFile(before.rows), newFiles = groupByFile(after.rows);
  const categories = new Set<string>();
  let modified = 0, added = 0, removed = 0;
  for (const file of new Set([...oldFiles.keys(), ...newFiles.keys()])) {
    const left = oldFiles.get(file) ?? [], right = newFiles.get(file) ?? [];
    const oldRows = unmatched(left, right), newRows = unmatched(right, left);
    const pairs = Math.min(oldRows.length, newRows.length);
    modified += pairs;
    added += newRows.length - pairs;
    removed += oldRows.length - pairs;
    for (let i = 0; i < pairs; i++) {
      const a = groups(JSON.parse(oldRows[i])), b = groups(JSON.parse(newRows[i]));
      const keys = Object.keys(a).filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
      if (!keys.length) categories.add("order-or-other");
      for (const key of keys) categories.add(key);
    }
  }
  if (!added && !removed && !modified) categories.add("entry-order");
  return summary + ` added=${added} removed=${removed} modified=${modified} categories=${[...categories].join(",") || "membership"}`;
}
