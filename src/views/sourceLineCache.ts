import * as vscode from "vscode";
import { openSourceDocument } from "../utils/sourceLocationGuard";
import { isOutputDocument } from "../utils/documentEvents";

interface CacheEntry {
  text: string;
  version: number;
}

export class SourceLineCache implements vscode.Disposable {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly documentRequests = new Map<
    string,
    Promise<vscode.TextDocument>
  >();
  private readonly changeSubscription: vscode.Disposable;
  private readonly closeSubscription: vscode.Disposable;

  constructor(private readonly maximumLines = 2_000) {
    this.changeSubscription = vscode.workspace.onDidChangeTextDocument(
      (event) => {
        if (!isOutputDocument(event.document)) this.invalidate(event.document.uri);
      },
    );
    this.closeSubscription = vscode.workspace.onDidCloseTextDocument(doc => this.invalidate(doc.uri));
  }

  async line(uri: vscode.Uri, line: number, range?: object): Promise<string | undefined> {
    const document = await this.document(uri, range);
    if (line < 0 || line >= document.lineCount) {
      return undefined;
    }
    const key = this.key(uri, line);
    const cached = this.entries.get(key);
    if (cached?.version === document.version) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.text;
    }
    const text = document.lineAt(line).text;
    this.entries.set(key, { text, version: document.version });
    this.trim();
    return text;
  }

  invalidate(uri: vscode.Uri): void {
    const prefix = `${uri.toString()}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  dispose(): void {
    this.entries.clear();
    this.documentRequests.clear();
    this.changeSubscription.dispose();
    this.closeSubscription.dispose();
  }

  private async document(uri: vscode.Uri, range?: object): Promise<vscode.TextDocument> {
    const key = uri.toString();
    const existing = this.documentRequests.get(key);
    if (existing) {
      return existing;
    }
    const request = Promise.resolve(openSourceDocument(uri, range));
    this.documentRequests.set(key, request);
    try {
      return await request;
    } finally {
      if (this.documentRequests.get(key) === request) {
        this.documentRequests.delete(key);
      }
    }
  }

  private key(uri: vscode.Uri, line: number): string {
    return `${uri.toString()}:${line}`;
  }

  private trim(): void {
    while (this.entries.size > this.maximumLines) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.entries.delete(oldest);
    }
  }
}
