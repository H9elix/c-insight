import { createWriteStream } from "node:fs";
import { lstat, mkdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { readSnapshot, snapshotReadLimit, type Snapshot } from "./snapshotReader";
import { BUILTIN_SCHEMA, type BuiltinIndexStats } from "./model";
import { CACHE_WARNINGS, type BuiltinCacheLocation } from "./cachePolicy";
import { QueryLimit } from "./queryGuard";

type CacheStatus = Pick<BuiltinIndexStats, "cacheMode" | "cacheFile" | "cacheWarning" | "cacheSaved">;

/** Owns only the selected project snapshot and its unique temporary file. */
export class SnapshotCache {
  private saved = false;
  loadReason = "not-checked";
  private upgradePending = false;
  private warning?: string;
  constructor(readonly location: BuiltinCacheLocation) {
    this.warning = location.memoryReason;
  }

  get status(): CacheStatus {
    return { cacheMode: this.saved ? "project" : "memory", cacheFile: this.location.cacheFile,
      cacheWarning: this.warning, cacheSaved: this.saved };
  }

  async exists(): Promise<boolean> {
    if (!this.location.cacheFile) return false;
    try {
      await this.checkDirectory(false);
      return (await lstat(this.location.cacheFile)).isFile();
    } catch { return false; }
  }

  async load(maximumBytes: number, expectedKey?: string): Promise<Snapshot | undefined> {
    this.saved = false;
    this.upgradePending = false;
    this.loadReason = "memory-only";
    if (!this.location.cacheFile) return undefined;
    try { await this.checkDirectory(false); }
    catch { this.loadReason = "inaccessible"; this.warning = CACHE_WARNINGS.inaccessible; return undefined; }
    const current = await this.read(this.location.cacheFile, maximumBytes, expectedKey);
    if (current) { this.loadReason = "loaded"; this.saved = true; return current; }
    return undefined;
  }

  async save(changed: boolean, snapshot: () => AsyncIterable<string>, current: () => boolean = () => true): Promise<"upgraded" | void> {
    const file = this.location.cacheFile;
    if (!file) return;
    let temporary: string | undefined;
    try {
      if (!current()) return;
      await this.checkDirectory(true);
      // Never replace user-maintained ignore rules, including an existing symlink.
      if (this.location.projectRoot) await writeFile(join(dirname(file), ".gitignore"), "*\n", { flag: "wx" }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      if (changed || !this.saved || !await this.stamp(file)) {
        this.saved = false;
        temporary = `${file}.${randomUUID()}.tmp`;
        await pipeline(Readable.from(snapshot()), createGzip(), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
        if (!current()) return;
        await rename(temporary, file); temporary = undefined;
      }
      this.saved = true; this.warning = undefined;
      if (this.upgradePending) {
        this.upgradePending = false;
        return "upgraded";
      }
    } catch (error) {
      this.saved = false;
      if (error instanceof QueryLimit) throw error;
      this.warning = CACHE_WARNINGS.saveFailed;
    } finally {
      if (temporary) await unlink(temporary).catch(() => undefined);
    }
  }

  private async read(file: string, maximumBytes: number, key?: string): Promise<Snapshot | undefined> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > snapshotReadLimit(maximumBytes)) { this.loadReason = "invalid-file-or-size"; return undefined; }
      this.loadReason = "invalid-data";
      return await readSnapshot(file, maximumBytes, (schema, savedKey) => {
        if (key !== undefined && savedKey !== key) { this.loadReason = "configuration-changed"; return false; }
        if (schema === BUILTIN_SCHEMA) return true;
        this.loadReason = "schema-mismatch";
        // Check the header before attempting to decode any old model.
        this.upgradePending = schema === "c-insight-builtin-v4-encoding-c0.24.1-cpp0.23.4" ||
          schema === "c-insight-builtin-v5-subscript-c0.24.1-cpp0.23.4" ||
          schema === "c-insight-builtin-v6-ownership-c0.24.1-cpp0.23.4";
        return false;
      });
    } catch (error) {
      if (error instanceof QueryLimit) throw error;
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") this.loadReason = "missing";
    }
    return undefined;
  }

  private async stamp(file: string): Promise<string | undefined> {
    const info = await lstat(file).catch(() => undefined);
    return info?.isFile() ? `${info.dev}:${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}` : undefined;
  }

  private async checkDirectory(create: boolean): Promise<void> {
    const file = this.location.cacheFile!;
    if (!this.location.projectRoot) { if (create) await mkdir(dirname(file), { recursive: true }); return; }
    // Refuse symlinked internal directories rather than accidentally writing outside the project.
    const root = await realpath(this.location.projectRoot);
    for (const directory of [join(root, ".c-insight"), join(root, ".c-insight", "index")]) {
      if (create) await mkdir(directory).catch(error => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
      const info = await lstat(directory).catch(error => { if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; });
      if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error("Unsafe project cache directory");
    }
    const child = relative(this.location.projectRoot, dirname(file));
    if (child.startsWith("..") || isAbsolute(child)) throw new Error("Cache is outside its project");
  }
}
