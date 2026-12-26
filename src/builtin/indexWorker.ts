import { parentPort } from "node:worker_threads";
import { createHash } from "node:crypto";
import { getHeapStatistics } from "node:v8";
import { BuiltinParser } from "./parser";
import { BuiltinIndex, documentOutline } from "./index";
import { QueryGuard, QueryLimit } from "./queryGuard";
import { checkHeap, heapSample } from "./heapProtection";
import { packFile, unpackFile } from "./codec";
import { BUILTIN_SCHEMA, emptyBuiltinStats, SKIP_PAGE_SIZE, type IndexedFile, type BuiltinSkippedFile, type IgnoreRule, type SkipGroup, type SkipPage } from "./model";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";
import { SourceBuilder, installSourceBuilder, isSourceBuilder, type SourceFile, type SourceMetadata } from "./sourceBuilder";
import { SnapshotCache } from "./snapshotCache";
import { SnapshotScheduler } from "./snapshotScheduler";
import type { BuiltinCacheLocation } from "./cachePolicy";
import { tagSourceResult } from "./sourceProvenance";
import { assertRebuildHeadroom, fileLimit } from "./resourceLimits";
import { FileProgressReporter, type FileOutcome } from "./indexProgress";

interface DiskEntry extends SourceMetadata { model: IndexedFile }
interface WorkerMessage { id: number; method: string; params: any }
interface SnapshotJob { cache: SnapshotCache; key: string; revision: number; changed: boolean }
const parser = new BuiltinParser();
let index = new BuiltinIndex(), disk = new Map<string, DiskEntry>(), candidates = new Map<string, SourceFile>();
let skipped = new Map<string, BuiltinSkippedFile>();
let skipRevision = 0;
const sortedSkips = new Map<string, BuiltinSkippedFile[]>();
const ignoreKey = ({ uri, reason }: IgnoreRule) => reason + ":" + uri;
let ignored = new Set<string>();
let encodings: Record<string, number> = {}, encodingFallbacks = 0, guessedFiles = 0, gb18030Files = 0, manualEncodingFiles = 0;
let diskBytes = 0, revision = 0, persistedRevision = -1, foreground = 0, epoch = 0, generation = 0;
let stats = emptyBuiltinStats(), available = false;
let cache = new SnapshotCache({}), cacheIdentity = "", initialized = false, assets = "";
let builder: SourceBuilder | undefined;
let key = "", snapshotKey = "", maximumBytes = 128 * 1024 * 1024;
const overlays = new Map<string, IndexedFile>(), overlaySizes = new Map<string, number>();
const overlayDirty = new Map<string, boolean>();
let overlayBytes = 0, pending: Promise<unknown> = Promise.resolve();
const writer = new SnapshotScheduler<SnapshotJob>(saveSnapshot, publishPersistence, 750, error => {
  if (error instanceof QueryLimit) { protect(error.kind, "save"); return; }
  parentPort?.postMessage({ warning: `Snapshot writer failed: ${String(error)}` });
});

const release = () => index.clearQueryCaches();
function protect(kind: "heap" | "work" | "token", operation: string, uri?: string, count?: number) {
  if (kind !== "token") release();
  stats.heap = heapSample();
  stats.protection = { kind, operation, uri, skipped: count };
  parentPort?.postMessage({ stats, protection: stats.protection });
}

if (isSourceBuilder) installSourceBuilder();
else parentPort?.on("message", (message: WorkerMessage) => {
  const run = async () => {
    const busy = message.method === "query";
    if (busy) foreground++;
    try {
      const result = await handle(message.method, message.params);
      const inspect = ["skipPage", "fileCoverage", "indexedEncodings"].includes(message.method) ||
        message.method === "query" && message.params.method === "textDocument/semanticTokens";
      parentPort?.postMessage({ id: message.id, result, stats: inspect ? undefined : stats, generation });
    }
    catch (error) {
      if (error instanceof QueryLimit) {
        protect(error.kind, busy ? message.params.method : message.method, message.params.params?.textDocument?.uri);
      }
      if ((message.method === "sync" || message.method === "initialize") && !String(error).includes("superseded")) {
        stats.state = available ? "ready" : "failed"; stats.updating = false; stats.updateError = String(error);
        builder?.dispose(); builder = undefined;
      }
      parentPort?.postMessage({ id: message.id, error: String(error), guarded: error instanceof QueryLimit, stats });
    } finally { if (busy) foreground--; }
  };
  // A build awaits a different CPU thread. Queries and invalidation never queue behind it.
  if (["query", "stats", "invalidate", "skipPage", "fileCoverage", "indexedEncodings", "setIgnored"].includes(message.method)) void run();
  else pending = pending.then(run);
});

async function handle(method: string, params: any): Promise<unknown> {
  if (method === "initialize") {
    // Replacement workers must not reuse old query generations or skip-page IDs.
    generation = params.generation ?? 0;
    skipRevision = params.skipRevision ?? 0;
    stats.skipRevision = skipRevision;
    maximumBytes = params.maximumBytes; assets = params.assets;
    await parser.initialize(assets);
    if ("cacheFile" in params) await configureCache(params);
    initialized = true; refreshStats(); return true;
  }
  if (!initialized) throw new Error("Built-in Index worker is not initialized");
  if (method === "clearProtection") {
    stats.protection = undefined; stats.heap = heapSample(); return true;
  }
  if (method === "checkCache") {
    await configureCache(params);
    refreshStats();
    return available && stats.cacheLoaded && key === params.key && snapshotKey === (params.snapshotKey ?? params.key);
  }
  if (method === "documentOutline") {
    checkHeap(release);
    // A local outline must not populate disk models, overlays, snapshots or project statistics.
    return documentOutline(parser.parse(params.uri, params.text));
  }
  if (method === "invalidate") {
    epoch++; builder?.dispose(); builder = undefined;
    if (params.blockQueries) { available = false; stats.state = "indexing"; }
    stats.updating = false; refreshStats(); return true;
  }
  if (method === "sync") return synchronize(params);
  if (method === "skipPage") return skipPage(params);
  if (method === "indexedEncodings") return Array.from(disk, ([uri, entry]) => ({ uri, encoding: entry.encoding }));
  if (method === "fileCoverage") {
    return (params.uris as string[]).map(uri => {
      const file = skipped.get(uri);
      if (file) return { reason: file.reason, size: file.size, ignored: skipGroup(file) === "ignored" };
      return disk.has(uri) ? "indexed" : "missing";
    });
  }
  if (method === "setIgnored") {
    ignored = new Set((params.rules as IgnoreRule[]).map(ignoreKey));
    summarizeSkips();
    return true;
  }
  if (method === "flush") { await writer.flush(); publishPersistence(); return stats; }
  if (method === "retire") {
    // A pending snapshot belongs to the old budget. Let an active write clean up
    // its temporary file before the host terminates this worker.
    writer.cancel();
    await writer.flush();
    return true;
  }
  if (method === "query") {
    if (!available) throw new Error("Source index is not ready for this workspace");
    checkHeap(release);
    for (const document of params.documents ?? []) {
      if (Buffer.byteLength(document.text) > fileLimit(params.maximumFileSize, document.approvedBytes)) throw new Error("Open document exceeds cInsight.builtin.maximumFileSize");
      if (index.files.get(document.uri)?.hash !== createHash("sha256").update(document.text).digest("hex")) {
        const packed = packFile(parser.parse(document.uri, document.text)), size = Buffer.byteLength(JSON.stringify(packed));
        const bytes = overlayBytes - (overlaySizes.get(document.uri) ?? 0) + size;
        if (bytes > maximumBytes) throw new Error("Unsaved source models exceed cInsight.builtin.maximumIndexSize");
        checkHeap(release);
        const model = unpackFile(packed);
        index.update(model); overlays.set(document.uri, model); overlayBytes = bytes; overlaySizes.set(document.uri, size);
      }
      if (overlays.has(document.uri)) overlayDirty.set(document.uri, document.dirty !== false);
    }
    const open = new Set<string>(params.openUris);
    for (const uri of overlays.keys()) if (!open.has(uri)) restoreOverlay(uri);
    const proof = params.params.item?.data?.cInsightSource;
    if (proof && proof.hash !== index.files.get(params.params.item.uri)?.hash) throw new Error("Source index item is stale; refresh the result before expanding it");
    const guard = new QueryGuard(() => checkHeap(release), params.params.cancelled);
    if (params.method === "textDocument/semanticTokens") {
      const uri = params.params.textDocument.uri;
      const result = index.semanticTokens(uri, params.params, guard);
      if (result) checkHeap(release);
      if (result && guard.skipped) protect("token", params.method, uri, guard.skipped);
      return result;
    }
    refreshStats();
    if (params.method === "textDocument/completion") {
      const uri = params.params.textDocument.uri;
      const file = index.files.get(uri);
      if (!file) return { needsDocument: true };
      let context = parser.completionContext(file, params.params.offset);
      if (context === undefined) {
        const target = params.documents.find((doc: { uri: string }) => doc.uri === uri);
        if (!target) return { needsDocument: true };
        parser.syntax(uri, target.text);
        context = parser.completionContext(file, params.params.offset);
      }
      return context ? index.guarded(guard, () => index.complete(file, context)) : { items: [], incomplete: false };
    }
    const result = index.guarded(guard, () => index.query(params.method, params.params));
    checkHeap(release);
    const tagged = tagSourceResult(result, index.files, generation, params.params.textDocument?.uri ?? params.params.item?.uri, params.method, disk, guard);
    checkHeap(release);
    return tagged;
  }
  if (method === "stats") return stats;
  throw new Error(`Unknown Built-in Index worker operation: ${method}`);
}

async function synchronize(params: any): Promise<unknown> {
  if (params.ignored) ignored = new Set((params.ignored as IgnoreRule[]).map(ignoreKey));
  maximumBytes = params.maximumBytes;
  if ("cacheFile" in params) await configureCache(params);
  const transaction = epoch;
  const current = () => { if (transaction !== epoch) throw new Error("Source build superseded"); };
  const rebuild = params.rebuild === true;
  const checkMemory = () => {
    checkHeap(release);
    if (rebuild) assertRebuildHeadroom(getHeapStatistics());
  };
  const full = rebuild || params.mode !== "incremental";
  if (!full && key !== params.key) throw new Error("Full synchronization is required after an index configuration change");
  if (key && key !== params.key) available = false;
  stats = { ...stats, state: available ? "ready" : "indexing", updating: true, updateError: undefined, updateMode: rebuild ? "rebuild" : full ? "full" : "incremental", checked: 0, parsed: 0 };
  checkMemory();
  publishPersistence();
  const samples = params.debug ? [] as {uri: string; detail: string}[] : undefined;
  const changes = new Map<string, DiskEntry | undefined>();
  const nextSkipped = full ? new Map<string, BuiltinSkippedFile>() : new Map(skipped);
  const nextCandidates = full ? new Map<string, SourceFile>((params.files as SourceFile[]).map(file => [file.uri, file])) : candidates;
  let bytes = full ? 0 : diskBytes;
  const fullEntries = new Map<string, DiskEntry>();
  const change = (uri: string, entry: DiskEntry | undefined) => {
    const previous = full ? fullEntries.get(uri) : changes.has(uri) ? changes.get(uri) : disk.get(uri);
    bytes += (entry?.modelBytes ?? 0) - (previous?.modelBytes ?? 0);
    if (full) { if (entry) fullEntries.set(uri, entry); else fullEntries.delete(uri); }
    if (entry !== disk.get(uri)) changes.set(uri, entry); else changes.delete(uri);
  };
  if (full) { for (const uri of disk.keys()) if (!nextCandidates.has(uri)) change(uri, undefined); }
  else for (const uri of params.deleted ?? []) { change(uri, undefined); nextSkipped.delete(uri); }
  if (rebuild) { builder?.dispose(); builder = undefined; }
  builder ??= new SourceBuilder(__filename, assets, maximumBytes);
  const prepare = async (file: SourceFile, notified: boolean): Promise<FileOutcome> => {
    checkMemory();
    current();
    const previous = disk.get(file.uri);
    const metadata = !rebuild && previous ? { mtime: previous.mtime, ctime: previous.ctime, size: previous.size, modelBytes: previous.modelBytes, encodingPolicy: previous.encodingPolicy,
      encoding: previous.encoding, origin: previous.origin, fallback: previous.fallback, hash: previous.model.hash } : undefined;
    const result = await builder!.prepare(file, metadata, fileLimit(params.maximumFileSize, file.approvedBytes), notified);
    current();
    if (result.kind === "skip") {
      if (samples && samples.length < 10) samples.push({uri: file.uri, detail: "skip=" + result.reason});
      nextSkipped.set(file.uri, { uri: file.uri, reason: result.reason, size: result.size, warning: result.warning,
        ...(result.canTryGB18030 ? { canTryGB18030: true } : {}) });
      change(file.uri, undefined);
      if (result.warning && nextSkipped.size <= 10) parentPort?.postMessage({ warning: `Skipped source file ${file.uri}: ${result.warning}` });
      return "skipped";
    }
    checkMemory();
    const entry = result.kind === "reuse" ? previous! : { ...result.metadata, model: result.model ? unpackFile(result.model) : previous!.model };
    if (samples && samples.length < 10 && (entry.fallback || entry.origin === "manual" || entry.origin === "gb18030" || !full)) {
      samples.push({uri: file.uri, detail: `origin=${entry.origin} encoding=${entry.encoding} fallback=${entry.fallback}`});
    }
    const allocated = full ? fullEntries.get(file.uri) : changes.has(file.uri) ? changes.get(file.uri) : previous;
    if (bytes - (allocated?.modelBytes ?? 0) + entry.modelBytes > maximumBytes) {
      nextSkipped.set(file.uri, { uri: file.uri, reason: "budget", size: entry.size, modelBytes: entry.modelBytes });
      change(file.uri, undefined); return "skipped";
    }
    nextSkipped.delete(file.uri); change(file.uri, entry);
    return entry.model === previous?.model ? "reused" : "parsed";
  };
  const files: SourceFile[] = params.files;
  const progress = new FileProgressReporter(files.length, files =>
    parentPort?.postMessage({ progressId: params.progressId, files: { ...files, budget: { modelBytes: bytes, maximumBytes } } }));
  const record = (outcome: FileOutcome) => {
    stats.checked = (stats.checked ?? 0) + 1;
    if (outcome === "parsed") stats.parsed++;
    progress.complete(outcome);
  };
  for (const file of files) record(await prepare(file, !full));
  if (!full && bytes < diskBytes) {
    const checked = new Set(files.map(file => file.uri)), deleted = new Set<string>(params.deleted ?? []);
    for (const [uri, file] of nextSkipped) if (file.reason === "budget" && !checked.has(uri) && !deleted.has(uri) && candidates.has(uri)) {
      progress.phase("retrying");
      record(await prepare(candidates.get(uri)!, false));
    }
  }
  progress.phase("organizing");
  // Large reconciliations build new posting tables cooperatively, sharing immutable models.
  // Small changes never enumerate/rebuild the full index.
  let draft: BuiltinIndex | undefined;
  if (rebuild || changes.size > 32) {
    draft = new BuiltinIndex(); let started = performance.now();
    const models = function* () {
      for (const [uri, entry] of disk) if (!changes.has(uri)) yield entry.model;
      for (const entry of changes.values()) if (entry) yield entry.model;
    };
    for (const model of models()) {
      checkMemory();
      draft.update(model);
      if (performance.now() - started >= 4) { await turn(); current(); started = performance.now(); }
    }
  }
  current();
  checkMemory();
  const changed = rebuild || key !== params.key || snapshotKey !== (params.snapshotKey ?? params.key) || changes.size > 0 || !available;
  // Revalidate editor overlays against updated limits on the next query.
  if (key !== params.key) for (const uri of overlays.keys()) restoreOverlay(uri);
  for (const [uri, entry] of changes) {
    const previous = disk.get(uri); if (previous) countEncoding(previous, -1);
    if (entry) { disk.set(uri, entry); countEncoding(entry, 1); } else disk.delete(uri);
    if (overlays.has(uri) && overlayDirty.get(uri) === false) {
      overlays.delete(uri); overlayDirty.delete(uri); overlayBytes -= overlaySizes.get(uri) ?? 0; overlaySizes.delete(uri);
    }
    if (!draft) {
      const model = overlays.get(uri) ?? entry?.model;
      if (model) index.update(model); else index.remove(uri);
    }
  }
  if (draft) { for (const model of overlays.values()) draft.update(model); index = draft; }
  diskBytes = bytes; skipped = nextSkipped;
  if (full) candidates = nextCandidates;
  else { for (const uri of params.deleted ?? []) candidates.delete(uri); for (const file of files) candidates.set(file.uri, file); }
  key = params.key; snapshotKey = params.snapshotKey ?? key; available = true;
  stats.updating = false; stats.reused = Math.max(0, disk.size - stats.parsed);
  stats.maximumFileSize = params.maximumFileSize;
  summarizeDisk();
  if (changed) { revision++; generation++; }
  stats.heap = heapSample();
  stats.protection = undefined;
  refreshStats();
  if (cache.location.cacheFile && (changed || !cache.status.cacheSaved || revision !== persistedRevision)) {
    writer.schedule({ cache, key: snapshotKey, revision, changed: revision !== persistedRevision });
  }
  publishPersistence();
  if (samples) parentPort?.postMessage({ encodingSamples: samples, changed, progressId: params.progressId });
  if (changed) parentPort?.postMessage({ committed: generation, stats });
  return stats;
}

// A skip-only change need not invalidate symbol queries or rewrite a snapshot.
function summarizeDisk(): void {
  stats.modelBytes = diskBytes; stats.maximumBytes = maximumBytes;
  summarizeSkips();
}
function skipGroup(file: BuiltinSkippedFile): SkipGroup {
  return file.reason !== "binary" && ignored.has(ignoreKey(file)) ? "ignored" : file.reason;
}
function summarizeSkips(): void {
  sortedSkips.clear();
  stats.skipRevision = ++skipRevision;
  stats.skipped = skipped.size; stats.skipReasons = {}; stats.budgetSkippedBytes = 0;
  stats.ignoredReasons = {};
  for (const file of skipped.values()) {
    const { reason, modelBytes } = file;
    if (skipGroup(file) === "ignored") stats.ignoredReasons[reason] = (stats.ignoredReasons[reason] ?? 0) + 1;
    stats.skipReasons[reason] = (stats.skipReasons[reason] ?? 0) + 1;
    if (reason === "budget") stats.budgetSkippedBytes += modelBytes ?? 0;
  }
  stats.detail = skipped.size ? "Some source files were skipped; check skip reasons, source encoding and size budgets." : undefined;
}

function skipPage({ revision, reason, offset }: SkipPage): BuiltinSkippedFile[] {
  if (revision !== skipRevision) return [];
  let files = sortedSkips.get(reason);
  if (!files) {
    files = [...skipped.values()].filter(file => skipGroup(file) === reason)
      .map(file => ({ file, name: basename(fileURLToPath(file.uri)) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.file.uri.localeCompare(b.file.uri))
      .map(item => item.file);
    sortedSkips.set(reason, files);
  }
  return files.slice(offset, offset + SKIP_PAGE_SIZE);
}

function countEncoding(entry: DiskEntry, delta: number): void {
  const count = (encodings[entry.encoding] ?? 0) + delta;
  if (count) encodings[entry.encoding] = count; else delete encodings[entry.encoding];
  if (entry.fallback) encodingFallbacks += delta;
  if (entry.origin === "guess") guessedFiles += delta;
  if (entry.origin === "gb18030") gb18030Files += delta;
  if (entry.origin === "manual") manualEncodingFiles += delta;
}
function resetEncodingStats(): void { encodings = {}; encodingFallbacks = guessedFiles = gb18030Files = manualEncodingFiles = 0; }
function restoreOverlay(uri: string): void {
  const saved = disk.get(uri)?.model;
  if (saved) index.update(saved); else index.remove(uri);
  overlays.delete(uri); overlayBytes -= overlaySizes.get(uri) ?? 0; overlaySizes.delete(uri);
  overlayDirty.delete(uri);
}
function refreshStats(): void { Object.assign(stats, index.statistics, { state: available ? "ready" : stats.state, available, generation, encodings: { ...encodings }, encodingFallbacks, guessedFiles, gb18030Files, manualEncodingFiles }); }
function publishPersistence(): void {
  const persistence = writer.state;
  Object.assign(stats, cache.status, { persistence, available, generation, cacheSaved: persistence === "idle" && persistedRevision === revision && cache.status.cacheSaved });
  if (persistence !== "idle" && cache.location.cacheFile) stats.cacheMode = "project";
  parentPort?.postMessage({ stats });
}
async function saveSnapshot(job: SnapshotJob, current: () => boolean): Promise<void> {
  while (foreground && current()) await new Promise(resolve => setTimeout(resolve, 2));
  if (!current()) return;
  // Capture committed immutable entries only; builder drafts never enter this map.
  checkHeap(release);
  const entries = [...disk.entries()];
  const outcome = await job.cache.save(job.changed, async function* () {
    yield `{"schema":${JSON.stringify(BUILTIN_SCHEMA)},"key":${JSON.stringify(job.key)},"files":[`;
    let first = true, started = performance.now();
    for (const [uri, entry] of entries) {
      if (!current()) return;
      checkHeap(release);
      if (!first) yield ","; first = false;
      yield JSON.stringify([uri, { ...entry, model: packFile(entry.model) }]);
      if (performance.now() - started >= 4) {
        await turn();
        while (foreground && current()) await new Promise(resolve => setTimeout(resolve, 2));
        started = performance.now();
      }
    }
    yield "]}";
  }, current);
  if (current() && job.cache === cache && cache.status.cacheSaved) {
    persistedRevision = job.revision;
    if (outcome === "upgraded") parentPort?.postMessage({ upgradedCache: cache.location.cacheFile });
  }
}
async function configureCache(params: BuiltinCacheLocation & { key?: string; snapshotKey?: string; debug?: boolean }): Promise<void> {
  const identity = JSON.stringify([params.cacheFile, params.projectRoot, params.memoryReason]);
  if (identity === cacheIdentity) return;
  writer.cancel(); cacheIdentity = identity; cache = new SnapshotCache(params);
  available = false; disk.clear(); candidates.clear(); skipped.clear(); overlays.clear(); overlaySizes.clear(); overlayDirty.clear(); overlayBytes = 0; diskBytes = 0;
  resetEncodingStats(); key = ""; stats = emptyBuiltinStats(); index.replace([]); revision++; persistedRevision = -1;
  summarizeDisk();
  const saved = await cache.load(maximumBytes, params.snapshotKey ?? params.key).catch(error => {
    cacheIdentity = ""; throw error;
  });
  if (saved) {
    try {
      const decoded = saved.files;
      disk = new Map(decoded); diskBytes = decoded.reduce((bytes, [, entry]) => bytes + entry.modelBytes, 0);
      for (const [, entry] of decoded) countEncoding(entry, 1);
      key = params.key ?? saved.key; snapshotKey = saved.key;
      for (const [, entry] of decoded) {
        checkHeap(release);
        index.update(entry.model);
      }
      stats.heap = heapSample();
      stats.cacheLoaded = true; available = true; generation++;
      if (cache.status.cacheSaved) persistedRevision = revision;
    } catch (error) {
      disk.clear(); diskBytes = 0; resetEncodingStats(); index.replace([]);
      if (error instanceof QueryLimit) { cacheIdentity = ""; throw error; }
    }
  }
  summarizeDisk();
  Object.assign(stats, cache.status);
  if (params.debug) parentPort?.postMessage({snapshot: saved && !available ? "invalid-model" : cache.loadReason});
}
function turn(): Promise<void> { return new Promise(resolve => setImmediate(resolve)); }
