import { createWriteStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip, gunzip } from "node:zlib";
import { BUILTIN_SCHEMA, type BuiltinIndexStats } from "./model";
import type { BuiltinCacheLocation } from "./cachePolicy";

const decompress = promisify(gunzip);
interface Snapshot { schema: string; key: string; files: unknown[] }
type CacheStatus = Pick<BuiltinIndexStats, "cacheMode" | "cacheFile" | "cacheWarning" | "cacheMigrated" | "cacheSaved">;

/** Owns only the selected snapshot, its unique temporary file and the exact legacy file. */
export class SnapshotCache {
  private legacyStamp?: string;
  private saved = false;
  private warning?: string;
  private migrated = false;
  constructor(readonly location: BuiltinCacheLocation, private readonly legacyFile?: string) {
    this.warning = location.memoryReason;
  }

  get status(): CacheStatus {
    return { cacheMode: this.saved ? "project" : "memory", cacheFile: this.location.cacheFile,
      cacheWarning: this.warning, cacheMigrated: this.migrated, cacheSaved: this.saved };
  }

  get needsMigration(): boolean { return this.legacyStamp !== undefined; }

  async load(maximumBytes: number, expectedKey?: string): Promise<Snapshot | undefined> {
    if (!this.location.cacheFile) return undefined;
    try { await this.checkDirectory(false); }
    catch { this.warning = "Project cache directory is not accessible; the source index is kept in memory only."; return undefined; }
    if (this.legacyFile && this.legacyFile !== this.location.cacheFile) this.legacyStamp = await this.stamp(this.legacyFile);
    const current = await this.read(this.location.cacheFile, maximumBytes, expectedKey);
    if (current) { this.saved = true; return current; }
    return this.legacyStamp && this.legacyFile ? this.read(this.legacyFile, maximumBytes, expectedKey) : undefined;
  }

  async save(changed: boolean, key: string, maximumBytes: number, snapshot: () => AsyncIterable<string>, current: () => boolean = () => true): Promise<void> {
    const file = this.location.cacheFile;
    if (!file) return;
    let temporary: string | undefined;
    let migrating = false;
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
      if (this.legacyStamp && this.legacyFile) {
        migrating = true;
        // Read back only during migration, not on every warm query or ordinary save.
        if (!await this.read(file, maximumBytes, key)) { this.saved = false; throw new Error("Snapshot verification failed"); }
        if (current() && await this.stamp(this.legacyFile) === this.legacyStamp) {
          await unlink(this.legacyFile); this.migrated = true;
        }
        if (current()) this.legacyStamp = undefined;
      }
    } catch {
      if (this.saved && migrating) this.warning = "Project index is saved, but the legacy index could not be verified or removed; the legacy file was retained.";
      else { this.saved = false; this.warning = "Project cache could not be saved; the source index is kept in memory only. No private-storage fallback is used."; }
    } finally {
      if (temporary) await unlink(temporary).catch(() => undefined);
    }
  }

  private async read(file: string, maximumBytes: number, key?: string): Promise<Snapshot | undefined> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > maximumBytes + 1024 * 1024) return undefined;
      const saved = JSON.parse((await decompress(await readFile(file), { maxOutputLength: maximumBytes + 1024 * 1024 })).toString("utf8"));
      if (saved.schema === BUILTIN_SCHEMA && typeof saved.key === "string" && Array.isArray(saved.files) && (key === undefined || saved.key === key)) return saved;
    } catch { /* Missing, incompatible and damaged snapshots are rebuilt from source. */ }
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
