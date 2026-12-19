import * as path from "node:path";
import * as vscode from "vscode";
import { SourceParserClient } from "../builtin/sourceParserClient";
import type { IndexedFile } from "../builtin/model";
import { MiB } from "../builtin/resourceLimits";

type Declarations = Pick<IndexedFile, "uri" | "symbols">;

/** Parse an open document on demand, without starting a workspace index. */
export class MicrosoftCallSyntax implements vscode.Disposable {
  private parser?: SourceParserClient;
  private last?: { document: vscode.TextDocument; version: number; model: Promise<Declarations> };
  private idle?: ReturnType<typeof setTimeout>;

  constructor(private readonly extensionPath: string) {}

  private client(): SourceParserClient {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.dispose(), 60000);
    const assets = path.join(this.extensionPath, "dist");
    return this.parser ??= new SourceParserClient(path.join(assets, "builtinIndexWorker.js"), path.join(assets, "tree-sitter"), MiB);
  }

  async functionValues(document: vscode.TextDocument, position: vscode.Position) {
    const text = document.getText();
    if (Buffer.byteLength(text) > MiB) return;
    return this.client().functionValues(document.uri.toString(), text, document.offsetAt(position));
  }

  async read(document: vscode.TextDocument): Promise<Declarations | undefined> {
    if (document.isClosed || document.uri.scheme !== "file") return;
    const version = document.version;
    if (this.last?.document !== document || this.last.version !== version) {
      const text = document.getText();
      if (Buffer.byteLength(text) > MiB) return;
      this.last = { document, version, model: this.client().declarations(document.uri.toString(), text) };
    }
    const request = this.last;
    try {
      const model = await request.model;
      if (!document.isClosed && document.version === version) return model;
    } catch {
      if (request === this.last) this.dispose();
    }
    return undefined;
  }

  dispose(): void {
    clearTimeout(this.idle);
    this.parser?.dispose();
    this.parser = this.last = undefined;
  }
}
