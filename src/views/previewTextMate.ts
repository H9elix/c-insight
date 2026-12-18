import { join } from "node:path";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import type { SyntaxRequest, SyntaxSpan } from "./previewTextMateWorker";

const maximumDocumentSize = 2 * 1024 * 1024;
const budget = 250;
export class PreviewTextMate implements vscode.Disposable {
  private worker?: Worker;
  private active?: { key: string; promise: Promise<SyntaxSpan[][] | undefined> };
  private readonly documents = new WeakMap<vscode.TextDocument, number>();
  private nextDocument = 0;
  private disposed = false;

  highlight(document: vscode.TextDocument, start: number, end: number): Promise<SyntaxSpan[][] | undefined> | undefined {
    const language = document.languageId;
    if (this.disposed || (language !== "c" && language !== "cpp")) return undefined;
    if (document.offsetAt(document.lineAt(document.lineCount - 1).range.end) > maximumDocumentSize) return undefined;
    let identity = this.documents.get(document);
    if (identity === undefined) {
      identity = ++this.nextDocument;
      this.documents.set(document, identity);
    }
    const key = `${identity}:${document.version}:${language}`;
    const batch = `${key}:${start}:${end}`;
    if (this.active) return this.active.key === batch ? this.active.promise : undefined;
    const deadline = Date.now() + budget;
    const text = document.getText();
    if (Buffer.byteLength(text) > maximumDocumentSize) return undefined;
    const request = { key, scope: "source." + language, text, start, end, deadline };
    const running = this.run(request).catch(() => undefined);
    const promise = new Promise<SyntaxSpan[][] | undefined>(resolve => {
      const timeout = setTimeout(resolve, Math.max(0, deadline - Date.now()), undefined);
      void running.then(result => { clearTimeout(timeout); resolve(result); });
    });
    this.active = { key: batch, promise };
    void running.then(() => { this.active = undefined; });
    return promise;
  }

  private async run(request: SyntaxRequest): Promise<SyntaxSpan[][] | undefined> {
    if (this.disposed || Date.now() >= request.deadline) return undefined;
    const root = vscode.extensions.getExtension("H9elix.c-insight")?.extensionPath;
    const directory = root ? join(root, "dist") : __dirname;
    const worker = this.worker ??= new Worker(join(directory, "previewTextMateWorker.js"));
    return new Promise(resolve => {
      const finish = (result?: SyntaxSpan[][]) => {
        clearTimeout(watchdog);
        worker.off("message", finish);
        worker.off("exit", failed);
        worker.off("error", failed);
        resolve(result);
      };
      const failed = () => {
        if (this.worker === worker) this.worker = undefined;
        finish();
      };
      const watchdog = setTimeout(() => { void worker.terminate(); failed(); }, 1000);
      worker.once("message", finish);
      worker.once("exit", failed);
      worker.once("error", failed);
      worker.postMessage(request);
    });
  }

  dispose(): void {
    this.disposed = true;
    void this.worker?.terminate();
    this.worker = undefined;
  }
}
