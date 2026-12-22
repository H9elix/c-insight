import * as vscode from "vscode";
import type { AnalysisBackend } from "./builtinService";
import { BUILTIN_EXTENSIONS } from "./model";
import { isBuiltinCachePath } from "./cachePolicy";

/** Shared by the native editor and preview. Never invoke another extension's provider. */
export class BuiltinColors implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private epoch = 0;
  private disposed = false;
  private cache = new WeakMap<vscode.TextDocument, { version: number; data: Uint32Array }>();

  constructor(private readonly backend: AnalysisBackend) {
    const invalidate = () => { this.epoch++; this.cache = new WeakMap(); };
    if (backend.onDidInvalidate) this.subscriptions.push(backend.onDidInvalidate(invalidate));
    if (backend.onDidCommit) this.subscriptions.push(backend.onDidCommit(() => {
      invalidate();
      this.emitter.fire();
    }));
  }

  async tokens(doc: vscode.TextDocument, range: vscode.Range | undefined, token: vscode.CancellationToken): Promise<Uint32Array | undefined> {
    const { version, uri } = doc;
    if (this.disposed || token.isCancellationRequested || doc.isClosed || uri.scheme !== "file" ||
      !BUILTIN_EXTENSIONS.test(uri.fsPath) || isBuiltinCachePath(uri.path) || this.backend.consent?.required) return;
    const status = this.backend.status;
    if (!status?.available && status?.state !== "idle") return;
    const cached = this.cache.get(doc);
    if (!range && cached?.version === version) return cached.data;
    const epoch = this.epoch;
    const cancelled = new Int32Array(new SharedArrayBuffer(4));
    const listener = token.onCancellationRequested(() => Atomics.store(cancelled, 0, 1));
    try {
      const data = await this.backend.request("textDocument/semanticTokens", {
        textDocument: { uri: uri.toString() }, cancelled,
        range: range && { start: { line: range.start.line, character: range.start.character },
          end: { line: range.end.line, character: range.end.character } },
      }, token);
      if (this.disposed || epoch !== this.epoch || token.isCancellationRequested ||
        doc.isClosed || version !== doc.version || !(data instanceof Uint32Array)) return;
      if (!range) this.cache.set(doc, { version, data });
      return data;
    } finally {
      listener.dispose();
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const subscription of this.subscriptions) subscription.dispose();
    this.emitter.dispose();
  }
}
