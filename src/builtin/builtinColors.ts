import * as vscode from "vscode";
import type { AnalysisBackend } from "./builtinService";
import { BUILTIN_EXTENSIONS } from "./model";
import { isBuiltinCachePath } from "./cachePolicy";
import { TokenLines } from "./semanticTokens";

/** Shared by the native editor and preview. Never invoke another extension's provider. */
export class BuiltinColors implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private epoch = 0;
  private disposed = false;
  private cache = new WeakMap<vscode.TextDocument, { version: number; tokens: TokenLines }>();
  private refresh?: NodeJS.Immediate;

  constructor(private readonly backend: AnalysisBackend) {
    const invalidate = () => { this.epoch++; this.cache = new WeakMap(); };
    const changed = () => {
      invalidate();
      if (!this.refresh) this.refresh = setImmediate(() => {
        this.refresh = undefined;
        if (!this.disposed) this.emitter.fire();
      });
    };
    if (backend.onDidInvalidate) this.subscriptions.push(backend.onDidInvalidate(invalidate));
    if (backend.onDidCommit) this.subscriptions.push(backend.onDidCommit(changed));
    // A warm snapshot can become available without a new index commit.
    let available = Boolean(backend.status?.available);
    if (backend.onDidChange) this.subscriptions.push(backend.onDidChange(status => {
      if (Boolean(status.available) === available) return;
      available = Boolean(status.available);
      changed();
    }));
  }

  async tokens(doc: vscode.TextDocument, range: vscode.Range | undefined, token: vscode.CancellationToken): Promise<Uint32Array | undefined> {
    const { version, uri } = doc;
    if (this.disposed || token.isCancellationRequested || doc.isClosed || uri.scheme !== "file" ||
      !BUILTIN_EXTENSIONS.test(uri.fsPath) || isBuiltinCachePath(uri.path) || this.backend.consent?.required) return;
    const status = this.backend.status;
    if (!status?.available && status?.state !== "idle") return;
    const cached = this.cache.get(doc);
    if (cached?.version === version) return range ? cached.tokens.slice(range) : cached.tokens.data.slice();
    const epoch = this.epoch;
    if (!range) {
      // Let an already queued visible-range request reach the worker first.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (this.disposed || token.isCancellationRequested || doc.isClosed || doc.version !== version || epoch !== this.epoch) return;
    }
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
      // VS Code may transfer the returned buffer. Keep an independent, bounded copy.
      if (!range && data.byteLength <= 1024 * 1024) {
        this.cache.set(doc, { version, tokens: new TokenLines(data.slice()) });
      }
      return data;
    } finally {
      listener.dispose();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.refresh) clearImmediate(this.refresh);
    for (const subscription of this.subscriptions) subscription.dispose();
    this.emitter.dispose();
  }
}
