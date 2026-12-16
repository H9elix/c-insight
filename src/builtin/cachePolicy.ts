import { createHash } from "node:crypto";
import * as path from "node:path";

export const BUILTIN_CACHE_GLOB = "**/.c-insight/index/**";
// Worker messages are also written verbatim to the log; localize only for display.
export const CACHE_WARNINGS = {
  noFolder: "No writable local project folder is available; the source index is kept in memory only.",
  inaccessible: "Project cache directory is not accessible; the source index is kept in memory only.",
  saveFailed: "Project cache could not be saved; the source index is kept in memory only.",
} as const;
export interface BuiltinCacheLocation { cacheFile?: string; projectRoot?: string; memoryReason?: string }

/** Keep each aggregate workspace index under its first folder, not VS Code storage. */
export function builtinCacheLocation(roots: readonly { uri: string; fsPath?: string }[]): BuiltinCacheLocation {
  if (!roots[0]?.fsPath) return { memoryReason: CACHE_WARNINGS.noFolder };
  const identity = createHash("sha256").update(JSON.stringify(roots.map(root => root.uri))).digest("hex");
  return { projectRoot: roots[0].fsPath, cacheFile: path.join(roots[0].fsPath, ".c-insight", "index", `builtin-${identity}.json.gz`) };
}

export function isBuiltinCachePath(value: string): boolean {
  return /(?:^|\/)\.c-insight\/index(?:\/|$)/.test(value.replaceAll("\\", "/"));
}

/** Container directory events do not represent a newly discoverable project file. */
export function isBuiltinCacheEvent(value: string): boolean {
  return isBuiltinCachePath(value) || /(?:^|\/)\.c-insight\/?$/.test(value.replaceAll("\\", "/"));
}

/** Overfetch only when internal files consume the native discovery limit. */
export async function discoverWithoutBuiltinCache<T extends { path: string }>(
  maximum: number, discover: (limit: number) => PromiseLike<readonly T[]>, cancelled: () => boolean,
): Promise<T[]> {
  let limit = maximum + 1;
  while (!cancelled()) {
    const files = await discover(limit), visible = files.filter(file => !isBuiltinCachePath(file.path));
    if (visible.length > maximum || files.length < limit) return visible.slice(0, maximum + 1);
    limit += Math.max(maximum + 1, files.length - visible.length);
  }
  return [];
}
