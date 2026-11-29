import * as path from "node:path";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import { minimatch } from "minimatch";
import { BUILTIN_EXTENSIONS, BUILTIN_GLOB, emptyBuiltinStats, type BuiltinIndexStats } from "./model";
import { builtinCacheLocation, isBuiltinCachePath } from "./cachePolicy";

export interface AnalysisBackend {
  readonly status?: BuiltinIndexStats;
  request(method: string, params: unknown, token?: vscode.CancellationToken): Promise<unknown>;
}

/** Only filesystem discovery and buffer capture run in the Extension Host. */
export class BuiltinService implements AnalysisBackend, vscode.Disposable {
  private worker?: Worker;
  private initialized?: Promise<void>;
  private indexing?: Promise<void>;
  private dirty = true;
  private revision = 0;
  private nextId = 0;
  private disposed = false;
  private failure?: Error;
  private stats = emptyBuiltinStats();
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly documentVersions = new Map<string, number>();
  private readonly emitter = new vscode.EventEmitter<BuiltinIndexStats>();
  private readonly invalidationEmitter = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly cacheWarnings = new Set<string>();
  readonly onDidChange = this.emitter.event;
  readonly onDidInvalidate = this.invalidationEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext, private readonly output: vscode.OutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher(BUILTIN_GLOB);
    const invalidate = () => { this.dirty = true; this.revision++; this.invalidationEmitter.fire(); };
    const sourceChanged = (uri: vscode.Uri) => { if (!isBuiltinCachePath(uri.path)) invalidate(); };
    this.subscriptions.push(watcher, watcher.onDidCreate(sourceChanged), watcher.onDidChange(sourceChanged), watcher.onDidDelete(sourceChanged),
      vscode.workspace.onDidCloseTextDocument(document => { this.documentVersions.delete(document.uri.toString()); if (BUILTIN_EXTENSIONS.test(document.uri.fsPath) && !isBuiltinCachePath(document.uri.path)) this.invalidationEmitter.fire(); }),
      vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length && BUILTIN_EXTENSIONS.test(event.document.uri.fsPath) && !isBuiltinCachePath(event.document.uri.path)) this.invalidationEmitter.fire(); }),
      vscode.workspace.onDidChangeWorkspaceFolders(invalidate), vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration("cInsight.builtin") || event.affectsConfiguration("files.exclude")) invalidate();
      }));
  }

  get status(): BuiltinIndexStats { return { ...this.stats }; }

  async request(method: string, params: any, token?: vscode.CancellationToken): Promise<unknown> {
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    if (this.failure) throw new Error(`Tree-sitter worker is unavailable. Adjust source budgets/exclusions and Reload Window. ${this.failure.message}`);
    // Cancellation detaches only this observer, not other callers sharing the build.
    await this.observe(this.ensureIndexed(), token);
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    return this.observe(this.query(method, params), token);
  }

  private async query(method: string, params: any): Promise<unknown> {
    const requested = params.textDocument?.uri ?? params.item?.uri;
    const documents = vscode.workspace.textDocuments.filter(document => document.uri.scheme === "file" && BUILTIN_EXTENSIONS.test(document.uri.fsPath) && !isBuiltinCachePath(document.uri.path));
    const changed = documents.filter(document => (document.isDirty || document.uri.toString() === requested) && this.documentVersions.get(document.uri.toString()) !== document.version);
    for (const document of changed) this.documentVersions.set(document.uri.toString(), document.version);
    try {
      return await this.send("query", { method, params, maximumFileSize: this.maximumFileSize(), openUris: documents.map(document => document.uri.toString()),
        documents: changed.map(document => ({ uri: document.uri.toString(), text: document.getText() })) });
    } catch (error) { this.documentVersions.clear(); throw error; }
  }

  private async ensureIndexed(): Promise<void> {
    if (this.disposed) throw new Error("Tree-sitter index is disposed");
    if (!this.initialized) {
      this.initialized = this.initialize().catch(error => { this.initialized = undefined; throw error; });
    }
    await this.initialized;
    while (this.dirty) {
      if (!this.indexing) {
        const revision = this.revision;
        this.indexing = this.synchronize().then(() => { this.dirty = this.revision !== revision; }).finally(() => { this.indexing = undefined; });
      }
      await this.indexing;
    }
  }

  private async initialize(): Promise<void> {
    const maximumMiB = vscode.workspace.getConfiguration("cInsight.builtin").get<number>("maximumIndexSize", 256);
    const worker = new Worker(path.join(this.context.extensionPath, "dist/builtinIndexWorker.js"), {
      resourceLimits: { maxOldGenerationSizeMb: Math.max(256, Math.min(2048, maximumMiB * 4)) },
    });
    this.worker = worker;
    worker.on("message", (message: { id?: number; result?: unknown; error?: string; stats?: BuiltinIndexStats; warning?: string }) => {
      if (message.warning) this.output.appendLine(`Tree-sitter: ${message.warning}`);
      if (message.stats) {
        this.stats = message.stats; this.emitter.fire(this.status);
        const warning = this.stats.cacheWarning && `${this.stats.cacheFile ?? "memory"}:${this.stats.cacheWarning}`;
        if (warning && !this.cacheWarnings.has(warning)) { this.cacheWarnings.add(warning); this.output.appendLine(`Tree-sitter: ${this.stats.cacheWarning}`); }
      }
      if (message.id === undefined) return;
      const observer = this.pending.get(message.id); this.pending.delete(message.id);
      if (message.error) observer?.reject(new Error(message.error)); else observer?.resolve(message.result);
    });
    const failed = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined; this.initialized = undefined; this.dirty = true;
      this.failure = error;
      this.stats = { ...this.stats, state: "failed", detail: String(error) }; this.emitter.fire(this.status);
      for (const observer of this.pending.values()) observer.reject(error); this.pending.clear();
      this.output.appendLine(`Tree-sitter worker failed: ${String(error)}`);
    };
    worker.on("error", failed);
    worker.on("exit", code => { if (!this.disposed) failed(new Error(`Tree-sitter worker exited (${code})`)); });
    const maximumBytes = maximumMiB * 1024 * 1024;
    try {
      await this.send("initialize", { assets: path.join(this.context.extensionPath, "dist/tree-sitter"), maximumBytes });
    } catch (error) {
      if (this.worker === worker) this.worker = undefined;
      this.failure = error instanceof Error ? error : new Error(String(error));
      await worker.terminate(); throw error;
    }
    this.output.appendLine("Tree-sitter source index initialized; no external language provider is used.");
  }

  private maximumFileSize(): number { return vscode.workspace.getConfiguration("cInsight.builtin").get<number>("maximumFileSize", 2) * 1024 * 1024; }

  private async synchronize(): Promise<void> {
    this.documentVersions.clear();
    const revision = this.revision;
    const roots = vscode.workspace.workspaceFolders ?? [];
    const config = vscode.workspace.getConfiguration("cInsight.builtin");
    const exclude = config.get<string[]>("exclude", ["**/.git/**", "**/node_modules/**"]);
    this.stats = { ...this.stats, state: "indexing" }; this.emitter.fire(this.status);
    const location = builtinCacheLocation(roots.map(folder => ({ uri: folder.uri.toString(), fsPath: folder.uri.scheme === "file" ? folder.uri.fsPath : undefined })));
    const key = JSON.stringify({ roots: roots.map(folder => folder.uri.toString()), exclude,
      filesExclude: vscode.workspace.getConfiguration("files").get("exclude"), maximumFileSize: this.maximumFileSize(), maximumIndexSize: config.get<number>("maximumIndexSize", 256) });
    const files = await vscode.workspace.findFiles(BUILTIN_GLOB);
    // A root change during discovery must not persist a stale file list under the new root.
    const sourceFiles = files.filter(uri => {
      if (uri.scheme !== "file" || isBuiltinCachePath(uri.path)) return false;
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      const relative = folder ? path.relative(folder.uri.fsPath, uri.fsPath).replaceAll("\\", "/") : uri.path;
      return !exclude.some(pattern => minimatch(relative, pattern, { dot: true }));
    }).map(uri => ({ uri: uri.toString(), path: uri.fsPath }));
    if (revision !== this.revision) return;
    await this.send("sync", { ...location, cacheFile: location.cacheFile, key,
      legacyCacheFile: this.context.storageUri?.scheme === "file" ? vscode.Uri.joinPath(this.context.storageUri, "tree-sitter-index.json.gz").fsPath : undefined,
      maximumBytes: config.get<number>("maximumIndexSize", 256) * 1024 * 1024, maximumFileSize: this.maximumFileSize(), files: sourceFiles });
    this.output.appendLine(`Tree-sitter index: ${this.stats.files} files, ${this.stats.symbols} symbols; parsed ${this.stats.parsed}, reused ${this.stats.reused}, skipped ${this.stats.skipped}.`);
  }

  private send(method: string, params: unknown): Promise<unknown> {
    if (!this.worker || this.disposed) return Promise.reject(new Error("Tree-sitter worker is not running"));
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
    for (const disposable of this.subscriptions) disposable.dispose();
    for (const observer of this.pending.values()) observer.reject(new Error("Tree-sitter index disposed"));
    this.pending.clear(); void this.worker?.terminate(); this.emitter.dispose(); this.invalidationEmitter.dispose();
  }
}
