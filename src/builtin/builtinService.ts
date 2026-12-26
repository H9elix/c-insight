import type { InsightLogger } from "../diagnostics/logger";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import { minimatch } from "minimatch";
import { BUILTIN_EXTENSIONS, BUILTIN_GLOB, emptyBuiltinStats, type BuiltinIndexStats, type BuiltinSkippedFile, type FileCoverage, type IgnoreRule, type SkipPage } from "./model";
import { builtinCacheLocation, isBuiltinCachePath, isBuiltinCacheEvent } from "./cachePolicy";
import { SourceChangeJournal, type SourceChangeBatch } from "./changeJournal";
import type { SourceEncodingPolicy } from "./sourceEncoding";
import type { IndexedEncoding, IndexEncoding } from "./model";
import { BuiltinProgressTracker, type FileProgress } from "./indexProgress";
import { fileLimit, MiB, queryHeapLimitMiB } from "./resourceLimits";
import { IndexConsent, indexScopeId } from "./indexConsent";
import { SnapshotCache } from "./snapshotCache";
import { protectionMessage } from "../diagnostics/analysisReliability";

export interface AnalysisBackend {
  readonly onDidChange?: vscode.Event<BuiltinIndexStats>;
  readonly onDidCommit?: vscode.Event<number>;
  readonly onDidInvalidate?: vscode.Event<void>;
  readonly indexDiagnostics?: Pick<BuiltinService, "status" | "skipPage" | "retryFile" | "showLog" | "ignored" | "setIgnored" |
    "fileLimits" | "setFileLimit" | "whenIdle" | "fileCoverage" | "setFileLimits" | "setIgnoredRules" | "retryFiles" |
    "fileEncodings" | "setFileEncodings" | "indexedEncodings" | "recover" | "clearProtection">;
  readonly consent?: IndexConsent;
  readonly status?: BuiltinIndexStats;
  request(method: string, params: unknown, token?: vscode.CancellationToken): Promise<unknown>;
  invalidate?(): void;
  refresh?(): Promise<void>;
  rebuild?(): Promise<void>;
}

function configuredBudget(): NonNullable<BuiltinIndexStats["configuredBudget"]> {
  const config = vscode.workspace.getConfiguration("cInsight.builtin");
  const scope = config.inspect<number>("maximumIndexSize");
  return {
    bytes: config.get<number>("maximumIndexSize", 256) * MiB,
    source: scope?.workspaceValue !== undefined ? "workspace" : scope?.globalValue !== undefined ? "user" : "default",
  };
}

/** Only filesystem discovery and buffer capture run in the Extension Host. */
export class BuiltinService implements AnalysisBackend, vscode.Disposable {
  readonly consent: IndexConsent;
  private worker?: Worker;
  private initialized?: Promise<void>;
  private indexing?: Promise<void>;
  private reconciliation?: Promise<void>;
  private maintenance?: { epoch: number; rebuild: boolean; promise: Promise<void> };
  private readonly journal = new SourceChangeJournal();
  private fullScans = 0;
  private nextId = 0;
  private disposed = false;
  private failure?: Error;
  private readonly notified = new Set<string>();
  private buildError?: Error;
  private blocked = false;
  private changeRevision = 0;
  private stats = emptyBuiltinStats();
  private budget = configuredBudget();
  private budgetTimer?: ReturnType<typeof setTimeout>;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly documentVersions = new Map<string, number>();
  private readonly emitter = new vscode.EventEmitter<BuiltinIndexStats>();
  private readonly progressEmitter = new vscode.EventEmitter<BuiltinIndexStats>();
  private readonly progress = new BuiltinProgressTracker(() => {
    if (!this.disposed) this.progressEmitter.fire(this.status);
  });
  private readonly invalidationEmitter = new vscode.EventEmitter<void>();
  private readonly commitEmitter = new vscode.EventEmitter<number>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly cacheWarnings = new Set<string>();
  readonly onDidChange = this.emitter.event;
  readonly onDidChangeProgress = this.progressEmitter.event;
  readonly onDidInvalidate = this.invalidationEmitter.event;
  readonly onDidCommit = this.commitEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext, private readonly output: InsightLogger) {
    this.consent = new IndexConsent(context.workspaceState, async () => {
      const { location, key, snapshotKey } = this.indexScope();
      if (!await new SnapshotCache(location).exists()) {
        this.output.debug("Index", () => `snapshot=${location.cacheFile ? "not-found-or-inaccessible" : "memory-only"}`);
        return false;
      }
      // A protected cache read is retryable, not a worker initialization failure.
      const loading = this.consent.needsValidation ? this.progress.start("build", true) : undefined;
      try {
        await this.ensureInitialized(true);
        const reusable = Boolean(await this.send("checkCache", { ...location, key, snapshotKey, debug: output.isEnabled("debug") }));
        output.debug("Index", () => `existing-snapshot reusable=${reusable}`);
        if (loading !== undefined) this.progress.finish(loading, true);
        return reusable;
      } catch (error) {
        if (loading !== undefined) this.progress.finish(loading, false);
        throw error;
      }
    }, output);
    this.subscriptions.push(this.consent);
    const watcher = vscode.workspace.createFileSystemWatcher(BUILTIN_GLOB);
    const sourceChanged = (uri: vscode.Uri, deleted = false) => {
      if (uri.scheme !== "file" || isBuiltinCachePath(uri.path) || !BUILTIN_EXTENSIONS.test(uri.fsPath)) return;
      this.output.compact("Index", "source", () => `change=${deleted ? "deleted" : "saved-or-watched"} path=${output.file(uri.fsPath)}`);
      this.changeRevision++; this.buildError = undefined; this.journal.record({ uri: uri.toString(), path: uri.fsPath, deleted }); this.invalidationEmitter.fire();
    };
    const operation = (uri: vscode.Uri, deleted = false) => {
      if (isBuiltinCacheEvent(uri.path)) return;
      if (BUILTIN_EXTENSIONS.test(uri.fsPath)) sourceChanged(uri, deleted); else this.invalidate(false, "directory-change");
    };
    this.subscriptions.push(watcher, watcher.onDidCreate(uri => sourceChanged(uri)), watcher.onDidChange(uri => sourceChanged(uri)), watcher.onDidDelete(uri => sourceChanged(uri, true)),
      vscode.workspace.onDidSaveTextDocument(document => sourceChanged(document.uri)),
      vscode.workspace.onDidCreateFiles(event => event.files.forEach(uri => operation(uri))),
      vscode.workspace.onDidDeleteFiles(event => event.files.forEach(uri => operation(uri, true))),
      vscode.workspace.onDidRenameFiles(event => event.files.forEach(file => { operation(file.oldUri, true); operation(file.newUri); })),
      vscode.workspace.onDidCloseTextDocument(document => { this.documentVersions.delete(document.uri.toString()); if (BUILTIN_EXTENSIONS.test(document.uri.fsPath) && !isBuiltinCachePath(document.uri.path)) this.invalidationEmitter.fire(); }),
      vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length && BUILTIN_EXTENSIONS.test(event.document.uri.fsPath) && !isBuiltinCachePath(event.document.uri.path)) this.invalidationEmitter.fire(); }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        clearTimeout(this.budgetTimer);
        this.budget = configuredBudget();
        this.invalidate(true, "workspace-folders");
        this.consent.reset();
      }), vscode.workspace.onDidChangeConfiguration(event => {
        const section = ["cInsight.builtin.maximumFileSize", "cInsight.builtin.exclude", "cInsight.builtin.gb18030Fallback",
          "files.exclude", "files.encoding", "files.autoGuessEncoding", "files.candidateGuessEncodings"].find(key => event.affectsConfiguration(key));
        if (!event.affectsConfiguration("cInsight.builtin.maximumIndexSize")) {
          if (section) this.invalidate(true, section);
          return;
        }
        const previous = this.budget;
        this.budget = configuredBudget();
        if (previous.bytes === this.budget.bytes) {
          if (section) this.invalidate(true, section);
          else if (previous.source !== this.budget.source) this.progressEmitter.fire(this.status);
          return;
        }
        this.invalidate(true, "cInsight.builtin.maximumIndexSize");
        // Reconcile only a live project. Opening settings must never grant consent
        // or start a cold scan. Queries and diagnostic repairs share this batch.
        clearTimeout(this.budgetTimer);
        if ((!this.fullScans && !this.stats.cacheLoaded) || this.consent.required || this.consent.needsValidation) return;
        this.budgetTimer = setTimeout(() => {
          this.budgetTimer = undefined;
          if (this.disposed || !this.blocked || this.consent.required || this.consent.needsValidation || this.failure || this.buildError) return;
          void this.whenIdle().catch(error => {
            if (!this.disposed && !this.failure && !this.buildError) this.output.error("Index", "Could not apply index budget", error);
          });
        }, 200);
      }));
  }

  get status(): BuiltinIndexStats {
    if (this.failure) return { ...this.stats, configuredBudget: this.budget, fullScans: this.fullScans, workerFailed: true, state: "failed", available: false, progress: undefined, updating: false };
    if (this.consent.required) return { ...emptyBuiltinStats(), available: false, fullScans: this.fullScans,
      needsConsent: true, needsRebuild: this.consent.needsRebuild };
    return { ...this.stats, ...this.progress.snapshot, configuredBudget: this.budget, state: this.blocked && this.stats.state !== "failed" ? "indexing" : this.stats.state, available: !this.blocked && this.stats.available,
    updateError: this.buildError ? String(this.buildError) : this.stats.updateError, updating: this.buildError ? false : this.stats.updating,
    pendingChanges: this.journal.pending, fullScans: this.fullScans }; }

  invalidate(blockQueries = false, reason = "explicit"): void {
    this.output.debug("Index", () => `invalidate reason=${reason} blockQueries=${blockQueries}`);
    this.changeRevision++; this.journal.invalidate(); this.buildError = undefined; this.blocked ||= blockQueries;
    this.progress.reset(blockQueries);
    if (this.worker && this.initialized) void this.send("invalidate", { blockQueries }).catch(() => undefined);
    this.invalidationEmitter.fire();
  }

  async whenIdle(): Promise<void> {
    if (this.consent.needsValidation) await this.consent.retryCheck();
    if (this.consent.required || this.consent.needsValidation) return;
    await this.ensureInitialized(); if (this.buildError) throw this.buildError; await this.reconcile();
  }
  refresh(): Promise<void> { return this.maintain(false); }
  rebuild(): Promise<void> { return this.maintain(true); }

  async recover(): Promise<void> {
    const failure = this.failure;
    if (!failure || this.disposed) return;
    const scope = indexScopeId();
    await Promise.allSettled([this.initialized, this.indexing, this.reconciliation, this.maintenance?.promise]);
    if (this.disposed || this.failure !== failure || scope !== indexScopeId()) return;
    this.output.info("Index", "Manual worker restart; checking the saved index");
    this.failure = undefined;
    this.documentVersions.clear();
    this.stats = { ...emptyBuiltinStats(), generation: this.stats.generation, skipRevision: this.stats.skipRevision };
    this.invalidate(true, "manual-recovery");
    this.consent.reset();
    this.emitter.fire(this.status);
    await this.whenIdle();
  }

  async clearProtection(guard: NonNullable<BuiltinIndexStats["protection"]>): Promise<void> {
    const current = this.stats.protection;
    if (!this.worker || !current || current.operation !== guard.operation || current.kind !== guard.kind || current.uri !== guard.uri) return;
    await this.send("clearProtection", {});
    this.notified.delete(guard.kind);
  }

  private notifyProtection(message: string, failed = false): void {
    const review = vscode.l10n.t("Review Options");
    const notice = failed ? vscode.window.showErrorMessage(message, review) : vscode.window.showWarningMessage(message, review);
    void notice.then(choice => {
      if (choice === review && !this.disposed) void vscode.commands.executeCommand("cInsight.setup");
    });
  }

  get indexDiagnostics() { return this; }
  get fileEncodings(): Map<string, IndexEncoding> {
    return new Map(this.context.workspaceState.get<[string, IndexEncoding][]>("builtinEncodings." + indexScopeId(), []));
  }
  async indexedEncodings(): Promise<IndexedEncoding[]> {
    if (!this.status.available) throw new vscode.CancellationError();
    return this.send("indexedEncodings", {}) as Promise<IndexedEncoding[]>;
  }
  async setFileEncodings(uris: readonly string[], encoding?: IndexEncoding): Promise<void> {
    const scope = indexScopeId();
    if (!scope || !uris.length || !this.status.available) return;
    this.output.debug("Encoding", () => `manual=${encoding ?? "automatic"} files=${uris.length}`);
    const rules = this.fileEncodings;
    for (const uri of uris) {
      if (encoding) rules.set(uri, encoding);
      else rules.delete(uri);
    }
    await this.context.workspaceState.update("builtinEncodings." + scope, rules.size ? [...rules] : undefined);
    if (scope !== indexScopeId() || this.disposed || this.consent.required) return;
    await this.retryFiles(uris.map(uri => vscode.Uri.parse(uri)));
  }
  get fileLimits(): Map<string, number> {
    return new Map(this.context.workspaceState.get<[string, number][]>("builtinLimits." + indexScopeId(), []));
  }
  setFileLimit(uri: string, cap?: number): Promise<void> {
    return this.setFileLimits(new Map([[uri, cap]]));
  }
  async setFileLimits(changes: ReadonlyMap<string, number | undefined>): Promise<void> {
    const scope = indexScopeId();
    if (!scope || !changes.size) return;
    const limits = this.fileLimits;
    const available = this.status.available;
    for (const [uri, cap] of changes) {
      if (cap === undefined) limits.delete(uri);
      else if (available) limits.set(uri, cap);
      else return;
    }
    await this.context.workspaceState.update("builtinLimits." + scope, limits.size ? [...limits] : undefined);
    if (scope !== indexScopeId() || this.failure || this.consent.required) return;
    this.invalidate(true, "file-limits");
    await this.whenIdle();
  }
  get ignored(): IgnoreRule[] {
    return this.context.workspaceState.get<IgnoreRule[]>("builtinIgnored." + indexScopeId(), []);
  }
  setIgnored(rule: IgnoreRule, ignore: boolean): Promise<void> {
    return this.setIgnoredRules([rule], ignore);
  }
  async setIgnoredRules(selected: readonly IgnoreRule[], ignore: boolean): Promise<void> {
    const scope = indexScopeId();
    if (!scope) return;
    const key = ({ uri, reason }: IgnoreRule) => reason + ":" + uri;
    const merged = new Map(this.ignored.map(rule => [key(rule), rule]));
    const before = merged.size;
    for (const { uri, reason } of selected) {
      if (reason === "binary") continue;
      const rule = { uri, reason };
      if (ignore) merged.set(key(rule), rule);
      else merged.delete(key(rule));
    }
    if (before === merged.size) return;
    const rules = [...merged.values()];
    await this.context.workspaceState.update("builtinIgnored." + scope, rules.length ? rules : undefined);
    if (scope === indexScopeId() && this.worker) await this.send("setIgnored", { rules });
  }
  showLog(): void { this.output.show(true); }
  async skipPage(page: SkipPage): Promise<BuiltinSkippedFile[]> {
    if (!this.status.available || page.revision !== this.stats.skipRevision) return [];
    const files = await this.send("skipPage", page) as BuiltinSkippedFile[];
    return this.status.available && page.revision === this.stats.skipRevision ? files : [];
  }
  async fileCoverage(uris: string[]): Promise<FileCoverage[]> {
    if (!this.status.available) throw new vscode.CancellationError();
    return this.send("fileCoverage", { uris }) as Promise<FileCoverage[]>;
  }
  retryFile(uri: vscode.Uri): Promise<void> { return this.retryFiles([uri]); }
  async retryFiles(uris: readonly vscode.Uri[]): Promise<void> {
    if (!this.status.available || !uris.length) return;
    let recorded = false;
    for (const uri of uris) {
      if (!vscode.workspace.getWorkspaceFolder(uri)) continue;
      this.journal.record({ uri: uri.toString(), path: uri.fsPath, retry: true });
      recorded = true;
    }
    if (!recorded) return;
    this.changeRevision++; this.buildError = undefined;
    this.invalidationEmitter.fire();
    await this.whenIdle();
  }

  private maintain(rebuild: boolean): Promise<void> {
    this.output.debug("Index", () => `maintenance requested rebuild=${rebuild} busy=${!!this.maintenance}`);
    if (this.consent.needsValidation) return this.consent.check(true).then(() =>
      this.consent.required || this.consent.needsValidation ? undefined : this.maintain(rebuild));
    if (this.consent.required) return Promise.reject(new vscode.CancellationError());
    const epoch = this.journal.currentEpoch;
    if (this.maintenance?.epoch === epoch && (this.maintenance.rebuild || !rebuild)) return this.maintenance.promise;
    this.buildError = undefined; this.changeRevision++; this.journal.requestFull(rebuild);
    const work = async () => {
      await this.ensureInitialized();
      do { await this.reconcile(); } while (epoch === this.journal.currentEpoch && (this.journal.pending || this.indexing));
    };
    const promise = new Promise<void>((resolve, reject) => {
      const scopeChanged = () => epoch !== this.journal.currentEpoch && !this.failure;
      const scopeError = () => new Error(vscode.l10n.t("The workspace or index configuration changed. Run the index command again."));
      const subscription = this.onDidInvalidate(() => { if (scopeChanged()) { subscription.dispose(); reject(scopeError()); } });
      void work().then(() => { subscription.dispose(); if (scopeChanged()) reject(scopeError()); else resolve(); }, error => { subscription.dispose(); reject(scopeChanged() ? scopeError() : error); });
    }).finally(() => { if (this.maintenance?.promise === promise) this.maintenance = undefined; });
    this.maintenance = { epoch, rebuild, promise };
    return promise;
  }

  async flush(): Promise<void> { if (this.worker && !this.disposed) { await this.indexing; await this.send("flush", {}); } }

  async request(method: string, params: any, token?: vscode.CancellationToken): Promise<unknown> {
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    if (this.consent.required || this.consent.needsValidation) {
      await this.observe(this.consent.check(true), token);
      if (this.consent.needsValidation) throw new vscode.CancellationError();
      if (this.consent.required) {
        this.consent.suggest();
        if (method !== "textDocument/documentSymbol") throw new vscode.CancellationError();
        const uri = params.textDocument.uri;
        const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri);
        if (!document || document.uri.scheme !== "file" || isBuiltinCachePath(document.uri.path)) return [];
        const text = document.getText();
        if (Buffer.byteLength(text) > fileLimit(this.maximumFileSize(), this.fileLimits.get(uri))) throw new Error("Open document exceeds cInsight.builtin.maximumFileSize");
        await this.observe(this.ensureInitialized(true), token);
        return this.observe(this.send("documentOutline", { uri, text }), token);
      }
    }
    if (this.failure) throw this.failure;
    await this.observe(this.ensureInitialized(), token);
    if (!this.buildError) {
      const updating = this.reconcile();
      if (this.status.available) void updating.catch(() => undefined);
      else await this.observe(this.waitForAvailability(updating), token);
    } else if (!this.status.available) throw this.buildError;
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    return this.observe(this.query(method, params), token);
  }

  private async query(method: string, params: any, resend = false): Promise<unknown> {
    const epoch = this.journal.currentEpoch;
    const requested = params.textDocument?.uri ?? params.item?.uri;
    this.output.debug("Index", () => `query=${method}${requested ? " file=" + this.output.file(vscode.Uri.parse(requested).fsPath) : ""}`);
    const documents = vscode.workspace.textDocuments.filter(document => document.uri.scheme === "file" && BUILTIN_EXTENSIONS.test(document.uri.fsPath) && !isBuiltinCachePath(document.uri.path));
    const changed = documents.filter(document => {
      const uri = document.uri.toString();
      return (resend && uri === requested) || ((document.isDirty || uri === requested) && this.documentVersions.get(uri) !== document.version);
    });
    const limits = changed.length ? this.fileLimits : undefined;
    for (const document of changed) this.documentVersions.set(document.uri.toString(), document.version);
    try {
      const result = await this.send("query", { method, params, maximumFileSize: this.maximumFileSize(), openUris: documents.map(document => document.uri.toString()),
        documents: changed.map(document => ({ uri: document.uri.toString(), text: document.getText(),
          approvedBytes: limits?.get(document.uri.toString()), dirty: document.isDirty })) });
      if (epoch !== this.journal.currentEpoch) throw new vscode.CancellationError();
      // A document may still be indexed after its syntax tree left the bounded parser cache.
      if (method === "textDocument/completion" && (result as { needsDocument?: boolean })?.needsDocument) {
        return resend ? undefined : this.query(method, params, true);
      }
      return result;
    } catch (error) { this.documentVersions.clear(); throw error; }
  }

  private async ensureInitialized(parserOnly = false): Promise<void> {
    if (this.disposed) throw new Error("Built-in Index is disposed");
    if (this.failure) throw this.failure;
    if (!this.initialized) {
      const loading = parserOnly ? undefined : this.progress.start("build", true);
      this.initialized = this.initialize(parserOnly).then(() => {
        if (loading !== undefined) this.progress.finish(loading, true);
      }, error => {
        this.initialized = undefined;
        if (loading !== undefined) this.progress.finish(loading, false);
        throw error;
      });
    }
    await this.initialized;
  }

  private reconcile(): Promise<void> {
    if (!this.reconciliation) {
      const shared = this.runReconciliation().finally(() => { if (this.reconciliation === shared) this.reconciliation = undefined; });
      this.reconciliation = shared;
    }
    return this.reconciliation;
  }

  private async runReconciliation(): Promise<void> {
    const observed = this.changeRevision;
    try { await this.ensureIndexed(); }
    catch (error) {
      if (this.disposed) throw error;
      if (this.failure) throw this.failure;
      if (observed !== this.changeRevision) return this.runReconciliation();
      const report = !this.buildError;
      this.buildError = error instanceof Error ? error : new Error(String(error));
      this.stats = { ...this.stats, state: this.status.available ? "ready" : "failed", updating: false, updateError: String(error) }; this.emitter.fire(this.status);
      if (report) this.output.error("Index", this.status.available
        ? "Background update failed; the last committed index is retained"
        : "Background update failed; no queryable index is available", error);
      throw error;
    }
  }

  private waitForAvailability(updating: Promise<void>): Promise<void> {
    if (this.status.available) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const subscription = this.onDidChange(() => { if (this.status.available) { subscription.dispose(); resolve(); } });
      void updating.then(() => {
        subscription.dispose();
        if (this.status.available) resolve(); else reject(new Error("Source index did not become available"));
      }, error => { subscription.dispose(); reject(error); });
    });
  }

  private async ensureIndexed(): Promise<void> {
    while (this.journal.pending || this.indexing) {
      if (this.consent.required || this.consent.needsValidation) return;
      if (!this.indexing) {
        const batch = this.journal.take();
        const operation = batch.rebuild ? "rebuild" : !batch.full ? "incremental" : this.status.available ? "check" : "build";
        const progressId = this.progress.start(operation);
        const trace = this.output.trace("Index", () =>
          `operation=${operation} batch=${progressId} changes=${batch.changes.length} epoch=${batch.epoch} servingPrevious=${!!this.status.available}`);
        const started = trace ? performance.now() : 0;
        this.indexing = this.synchronize(batch, progressId).then(() => {
          trace?.(() => `outcome=${batch.epoch === this.journal.currentEpoch ? "completed" : "superseded"} durationMs=${Math.round(performance.now() - started)} checked=${this.stats.checked} parsed=${this.stats.parsed} reused=${this.stats.reused} skips=${JSON.stringify(this.stats.skipReasons ?? {})}`);
          this.progress.finish(progressId, batch.epoch === this.journal.currentEpoch);
        }).catch(error => {
          trace?.(() => `outcome=${batch.epoch === this.journal.currentEpoch ? "failed" : "superseded"} durationMs=${Math.round(performance.now() - started)}`);
          this.progress.finish(progressId, false);
          if (this.failure) throw this.failure;
          if (batch.epoch !== this.journal.currentEpoch) return;
          this.journal.retry(batch); throw error;
        }).finally(() => { this.indexing = undefined; });
      }
      await this.indexing;
    }
  }

  /** V8 fixes the heap ceiling at startup. Only retire a worker between batches,
   * after a settings change has already made the old scope unqueryable. */
  private async growWorker(previous: Worker, epoch: number): Promise<void> {
    await this.send("retire", {});
    if (epoch !== this.journal.currentEpoch || this.disposed) return;
    if (this.failure) throw this.failure;
    this.worker = undefined; // Ignore late messages and the expected termination event.
    for (const observer of this.pending.values()) observer.reject(new vscode.CancellationError());
    this.pending.clear();
    this.documentVersions.clear();
    await previous.terminate();
    if (this.disposed) throw new vscode.CancellationError();
    // Defer cache selection to sync so a concurrent root change still observes consent.
    await this.initialize(true);
  }

  private async initialize(parserOnly: boolean): Promise<void> {
    const maximumMiB = vscode.workspace.getConfiguration("cInsight.builtin").get<number>("maximumIndexSize", 256);
    const worker = new Worker(path.join(this.context.extensionPath, "dist/builtinIndexWorker.js"), {
      // A forced rebuild retains a complete committed generation while staging
      // fresh models and posting tables. This is a ceiling, not a reservation.
      resourceLimits: { maxOldGenerationSizeMb: queryHeapLimitMiB(maximumMiB) },
    });
    this.worker = worker;
    this.output.debug("Index", () => `worker started modelMiB=${maximumMiB} heapLimitMiB=${worker.resourceLimits?.maxOldGenerationSizeMb}`);
    worker.on("message", (message: { protection?: BuiltinIndexStats["protection"]; guarded?: boolean; snapshot?: string; encodingSamples?: {uri: string; detail: string}[]; changed?: boolean; id?: number; result?: unknown; error?: string; stats?: BuiltinIndexStats; warning?: string; committed?: number; progressId?: number; files?: FileProgress; upgradedCache?: string }) => {
      if (this.disposed || this.worker !== worker) return;
      if (message.snapshot) this.output.debug("Index", () => `snapshot=${message.snapshot}`);
      if (message.encodingSamples && this.output.isEnabled("debug")) {
        this.output.debug("Index", () => `batch=${message.progressId} changed=${message.changed}`);
        for (const sample of message.encodingSamples) {
          this.output.debug("Encoding", () => `batch=${message.progressId} file=${this.output.file(vscode.Uri.parse(sample.uri).fsPath)} ${sample.detail}`);
        }
      }
      if (message.upgradedCache) {
        if (!this.consent.required && message.upgradedCache === this.indexScope().location.cacheFile) {
          void vscode.window.showInformationMessage(vscode.l10n.t("C Insight: The Built-in Index has been upgraded and rebuilt for this project."));
        }
        return;
      }
      if (message.progressId !== undefined && message.files) {
        this.progress.report(message.progressId, message.files);
        return;
      }
      if (message.warning) this.output.warn("Index", message.warning.startsWith("Skipped") ? "Source skipped; see Project Diagnostics" : "Snapshot writer failed");
      if (message.stats) {
        this.stats = message.stats; this.emitter.fire(this.status);
        const warning = this.stats.cacheWarning && `${this.stats.cacheFile ?? "memory"}:${this.stats.cacheWarning}`;
        if (warning && !this.cacheWarnings.has(warning)) { this.cacheWarnings.add(warning); this.output.warn("Index", "Snapshot unavailable; see Project Diagnostics"); }
      }
      const guard = message.protection;
      if (guard) {
        this.output.debug("Index", () => `guard=${guard.kind} operation=${guard.operation} skipped=${guard.skipped ?? 0} heap=${JSON.stringify(this.stats.heap)}${guard.uri ? " file=" + this.output.file(vscode.Uri.parse(guard.uri).fsPath) : ""}`);
        if (!this.notified.has(guard.kind)) {
          this.notified.add(guard.kind);
          this.output.warn("Index", `Protection: ${guard.kind} during ${guard.operation}`);
          this.notifyProtection(protectionMessage(vscode.l10n, guard));
        }
      }
      if (message.committed !== undefined) {
        this.output.debug("Index", () => `committed generation=${message.committed} modelBytes=${this.stats.modelBytes} heap=${JSON.stringify(this.stats.heap)}`);
        this.commitEmitter.fire(message.committed);
      }
      if (message.id === undefined) return;
      const observer = this.pending.get(message.id); this.pending.delete(message.id);
      if (message.guarded && message.stats?.protection) {
        const error = new Error(protectionMessage(vscode.l10n, message.stats.protection));
        error.name = "IndexProtection";
        observer?.reject(error);
      } else if (message.error) observer?.reject(new Error(message.error)); else observer?.resolve(message.result);
    });
    const failed = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined; this.initialized = undefined; this.journal.invalidate();
      this.failure = error;
      this.progress.reset();
      this.stats = { ...this.stats, state: "failed", detail: String(error) }; this.emitter.fire(this.status);
      for (const observer of this.pending.values()) observer.reject(error); this.pending.clear();
      this.output.error("Index", "Worker failed", error);
      if (!this.disposed) this.notifyProtection(vscode.l10n.t("C Insight: The Built-in Index worker stopped. Click the status bar to restart it."), true);
    };
    worker.on("error", failed);
    worker.on("exit", code => { if (!this.disposed) failed(new Error(`Built-in Index worker exited (${code})`)); });
    const maximumBytes = maximumMiB * 1024 * 1024;
    try {
      const scope = this.indexScope();
      await this.send("initialize", { assets: path.join(this.context.extensionPath, "dist/tree-sitter"), maximumBytes,
        generation: this.stats.generation, skipRevision: this.stats.skipRevision,
        ...parserOnly ? {} : scope.location, debug: this.output.isEnabled("debug"), key: scope.key, snapshotKey: scope.snapshotKey });
    } catch (error) {
      failed(error instanceof Error ? error : new Error(String(error)));
      await worker.terminate(); throw error;
    }
    this.output.info("Index", "Built-in Index initialized; no external language provider is used.");
  }

  private maximumFileSize(): number { return vscode.workspace.getConfiguration("cInsight.builtin").get<number>("maximumFileSize", 2) * 1024 * 1024; }

  private sourceEncodingPolicy(uri: vscode.Uri): SourceEncodingPolicy {
    const config = vscode.workspace.getConfiguration("files", uri);
    return { encoding: config.get<string>("encoding", "utf8"), autoGuessEncoding: config.get<boolean>("autoGuessEncoding", false),
      candidateGuessEncodings: config.get<string[]>("candidateGuessEncodings", []),
      gb18030Fallback: vscode.workspace.getConfiguration("cInsight.builtin", uri).get<boolean>("gb18030Fallback", false) || undefined };
  }

  private indexScope() {
    const roots = vscode.workspace.workspaceFolders ?? [];
    const config = vscode.workspace.getConfiguration("cInsight.builtin");
    const exclude = config.get<string[]>("exclude", ["**/.git/**", "**/node_modules/**"]);
    const location = builtinCacheLocation(roots.map(folder => ({ uri: folder.uri.toString(), fsPath: folder.uri.scheme === "file" ? folder.uri.fsPath : undefined })));
    const limits = this.fileLimits;
    const key = JSON.stringify({ roots: roots.map(folder => folder.uri.toString()), exclude,
      fileLimits: limits.size ? [...limits].sort() : undefined,
      sourcePolicies: roots.map(folder => ({ encoding: this.sourceEncodingPolicy(folder.uri), exclude: vscode.workspace.getConfiguration("files", folder.uri).get("exclude") })),
      filesExclude: vscode.workspace.getConfiguration("files").get("exclude"), maximumFileSize: this.maximumFileSize(), maximumIndexSize: config.get<number>("maximumIndexSize", 256) });
    // Per-file changes invalidate a warm snapshot, not the running index's entire scope.
    const rules = this.fileEncodings;
    const snapshotKey = rules.size ? key + ":" + createHash("sha256").update(JSON.stringify([...rules].sort())).digest("hex") : key;
    return { roots, config, exclude, location, key, limits, rules, snapshotKey };
  }

  private async synchronize(batch: SourceChangeBatch, progressId: number): Promise<void> {
    const heap = this.worker?.resourceLimits?.maxOldGenerationSizeMb;
    const required = queryHeapLimitMiB(this.budget.bytes / MiB);
    if (batch.full && this.blocked && this.worker && heap !== undefined && required > heap) {
      this.output.debug("Index", () => `worker resize heapLimitMiB=${heap} requiredMiB=${required}`);
      // Concurrent queries and maintenance must wait for the same replacement.
      this.initialized = this.growWorker(this.worker, batch.epoch);
      try { await this.initialized; }
      catch (error) { this.initialized = undefined; throw error; }
      if (batch.epoch !== this.journal.currentEpoch) return;
    }
    const { roots, config, exclude, location, key, limits, rules, snapshotKey } = this.indexScope();
    const started = this.output.isEnabled("debug") ? performance.now() : 0;
    this.stats = { ...this.stats, state: this.status.available ? "ready" : "indexing", updating: true, updateError: undefined }; this.emitter.fire(this.status);
    let files: vscode.Uri[];
    const deleted: string[] = [];
    if (!roots.length) files = [];
    else if (batch.full) { this.fullScans++; files = await vscode.workspace.findFiles(BUILTIN_GLOB); }
    else if (batch.changes.length >= 100 && batch.changes.some(change => change.retry)) {
      // Avoid thousands of round trips to the remote file service. Keep the
      // actual update incremental, including removals and files.exclude.
      const pending = new Set(batch.changes.map(change => change.uri));
      files = (await vscode.workspace.findFiles(BUILTIN_GLOB)).filter(uri => pending.delete(uri.toString()));
      for (const uri of pending) deleted.push(uri);
    }
    else {
      files = [];
      for (const change of batch.changes) {
        const uri = vscode.Uri.parse(change.uri), folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder) { deleted.push(change.uri); continue; }
        const relative = uri.path.slice(folder.uri.path.replace(/\/$/, "").length + 1);
        // A literal relative pattern preserves VS Code's folder/conditional files.exclude rules.
        const literal = relative.replace(/[?*\[\]{}]/g, character => `[${character}]`);
        const found = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, literal), undefined, 1);
        if (found.some(file => file.toString() === change.uri)) files.push(uri); else deleted.push(change.uri);
      }
    }
    // A root change during discovery must not persist a stale file list under the new root.
    const sourceFiles = files.filter(uri => {
      if (uri.scheme !== "file" || isBuiltinCachePath(uri.path)) return false;
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      const relative = folder ? path.relative(folder.uri.fsPath, uri.fsPath).replaceAll("\\", "/") : uri.path;
      return !exclude.some(pattern => minimatch(relative, pattern, { dot: true }));
    }).map(uri => ({ uri: uri.toString(), path: uri.fsPath,
      encodingPolicy: { ...this.sourceEncodingPolicy(uri), override: rules.get(uri.toString()) }, approvedBytes: limits.get(uri.toString()) }));
    if (batch.epoch !== this.journal.currentEpoch) return;
    this.output.debug("Index", () => `batch=${progressId} discoveryMs=${Math.round(performance.now() - started)} inputs=${sourceFiles.length} deleted=${deleted.length} encodingOverrides=${rules.size}`);
    try { await this.send("sync", { ...location, debug: this.output.isEnabled("debug"), cacheFile: location.cacheFile, key, snapshotKey, progressId,
      maximumBytes: config.get<number>("maximumIndexSize", 256) * 1024 * 1024, maximumFileSize: this.maximumFileSize(),
      mode: batch.full ? "full" : "incremental", rebuild: Boolean(batch.rebuild), files: sourceFiles, deleted, ignored: this.ignored }); }
    catch (error) {
      this.documentVersions.clear();
      if (String(error).includes("Full synchronization is required")) { this.invalidate(false, "snapshot-key-mismatch"); return; }
      throw error;
    }
    // Queries that passed ensureIndexed before this transaction may send overlays
    // while discovery is awaiting I/O. Invalidate their versions after the sync ack.
    this.documentVersions.clear();
    if (batch.epoch === this.journal.currentEpoch) this.blocked = false;
    this.emitter.fire(this.status);
    this.output.debug("Encoding", () => `batch=${progressId} encodings=${JSON.stringify(this.stats.encodings ?? {})} guessed=${this.stats.guessedFiles} manual=${this.stats.manualEncodingFiles} gb18030=${this.stats.gb18030Files} fallback=${this.stats.encodingFallbacks}`);
    this.output.info("Index", `Built-in Index (${this.stats.updateMode}): ${this.stats.files} files, ${this.stats.symbols} symbols; checked ${this.stats.checked}, parsed ${this.stats.parsed}, reused ${this.stats.reused}, skipped ${this.stats.skipped}.`);
  }

  private send(method: string, params: unknown): Promise<unknown> {
    if (!this.worker || this.disposed) return Promise.reject(new Error("Built-in Index worker is not running"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker!.postMessage({ id, method, params }); });
  }

  private observe<T>(promise: Promise<T>, token?: vscode.CancellationToken): Promise<T> {
    if (!token) return promise;
    return new Promise<T>((resolve, reject) => {
      const listener = token.onCancellationRequested(() => { listener.dispose(); reject(new vscode.CancellationError()); });
      promise.then(value => { listener.dispose(); if (token.isCancellationRequested) reject(new vscode.CancellationError()); else resolve(value); }, error => { listener.dispose(); reject(error); });
      if (token.isCancellationRequested) { listener.dispose(); reject(new vscode.CancellationError()); }
    });
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.budgetTimer);
    this.progress.reset();
    this.progressEmitter.dispose();
    for (const disposable of this.subscriptions) disposable.dispose();
    for (const observer of this.pending.values()) observer.reject(new Error("Built-in Index disposed"));
    this.pending.clear(); void this.worker?.terminate(); this.emitter.dispose(); this.invalidationEmitter.dispose(); this.commitEmitter.dispose();
  }
}
