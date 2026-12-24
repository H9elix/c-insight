import * as vscode from "vscode";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { LanguageClient, Location, LocationLink } from "vscode-languageclient/node";
import type { ClangdManager } from "./clangdManager";
import { diskMacroUsr, macroDefinitionPosition, macroEncodingRisk, mergeMacroReferences, type MacroEncodingRisk } from "./macroEncodingModel";
import { MacroEncodingNotice, MACRO_ENCODING_SETTING } from "./macroEncodingNotice";
import { isPrivateMacroDocument, macroDocumentUriKey, registerPrivateMacroDocument } from "./privateMacroDocuments";
import { runtimeDiagnostics } from "../diagnostics/runtimeDiagnostics";
import { isOutputDocument } from "../utils/documentEvents";

export interface MacroEncodingTransport {
  request<T>(client: LanguageClient, method: string, params: unknown, token: vscode.CancellationToken): Promise<T>;
}
interface SharedQuery {
  source: vscode.CancellationTokenSource;
  promise: Promise<Location[]>;
  observers: number;
  settled: boolean;
}

export class MacroEncodingFallback implements vscode.Disposable {
  private epoch = 0;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly notice: MacroEncodingNotice;
  private readonly inspections = new Map<string, Promise<Buffer | undefined>>();
  private readonly inspectedRisks = new Map<string, MacroEncodingRisk | undefined>();
  private readonly completed = new Map<string, Location[]>();
  private readonly pending = new Map<string, SharedQuery>();
  private readonly issues = new Map<string, string>();
  private readonly knownRiskFiles = new Set<string>();
  private tail: Promise<void> = Promise.resolve();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeStatus = this.emitter.event;

  constructor(private readonly manager: ClangdManager, private readonly transport: MacroEncodingTransport,
    context?: vscode.ExtensionContext, private readonly timeoutMs = 10_000) {
    this.notice = new MacroEncodingNotice(context);
    const watcher = vscode.workspace.createFileSystemWatcher("**/{*.{c,h,cc,hh,cpp,hpp,cxx,hxx,m,mm},compile_commands*.json,compile_flags.txt,.clangd}");
    this.subscriptions.push(watcher, watcher.onDidChange(() => this.invalidate()),
      watcher.onDidCreate(() => this.invalidate()), watcher.onDidDelete(() => this.invalidate()),
      vscode.workspace.onDidChangeTextDocument(event => {
        if (!isOutputDocument(event.document)) this.invalidate();
      }),
      vscode.workspace.onDidSaveTextDocument(() => this.invalidate()),
      vscode.workspace.onDidCreateFiles(() => this.invalidate()),
      vscode.workspace.onDidDeleteFiles(() => this.invalidate()),
      vscode.workspace.onDidRenameFiles(() => this.invalidate()),
      vscode.workspace.onDidChangeConfiguration(event => {
        if ([MACRO_ENCODING_SETTING, "cInsight.engine", "files.encoding", "files.autoGuessEncoding", "files.candidateGuessEncodings"].some(key => event.affectsConfiguration(key))) this.invalidate();
      }),
      manager.onDidChangeState(state => {
        if (["starting", "restarting", "stopped", "failed"].includes(state)) {
          this.invalidate();
          // A broken old transport must not hold the next server session's queue.
          this.tail = Promise.resolve();
        }
      }));
    let indexing = false;
    this.subscriptions.push(manager.onDidChangeIndexProgress(progress => {
      if (indexing && progress.status === "idle") this.invalidate();
      indexing = progress.status === "indexing";
    }));
  }

  issue(uri: vscode.Uri | undefined): string | undefined { return uri && this.issues.get(uri.toString()); }

  invalidate(): void {
    this.epoch++;
    this.inspections.clear();
    this.inspectedRisks.clear();
    this.completed.clear();
    for (const query of this.pending.values()) query.source.cancel();
    this.pending.clear();
    if (this.issues.size) { this.issues.clear(); this.emitter.fire(); }
  }

  dispose(): void {
    this.invalidate();
    this.notice.dispose();
    this.subscriptions.forEach(item => item.dispose());
    this.emitter.dispose();
  }

  async references(uri: vscode.Uri, position: vscode.Position, includeDeclaration: boolean,
    original: Location[], token?: vscode.CancellationToken): Promise<Location[]> {
    const document = vscode.workspace.textDocuments.find(item => item.uri.toString() === uri.toString());
    if (uri.scheme !== "file" || !document || document.isClosed || position.line >= document.lineCount) return original;
    // No file I/O, full-document copies or extra LSP requests on ordinary symbols.
    if (!macroDefinitionPosition(document.lineAt(position.line).text, { line: 0, character: position.character })) return original;
    if (document.isDirty) {
      if (this.enabled(uri) && this.knownRiskFiles.has(uri.toString())) this.setIssue(uri, vscode.l10n.t("Macro encoding fallback is unavailable for an unsaved macro definition. Save the file and refresh to query its disk identity."));
      return original;
    }
    const epoch = this.epoch, version = document.version, client = this.manager.languageClient;
    const text = document.getText();
    const fileKey = `${uri}:${version}`;
    let inspection = this.inspections.get(fileKey);
    if (!inspection) {
      inspection = (async () => {
        runtimeDiagnostics.increment("clangd.macroEncoding.fileChecks");
        // Keep compatibility inspection bounded even for exceptionally large source files.
        if ((await vscode.workspace.fs.stat(uri)).size > 8 * 1024 * 1024) return undefined;
        return Buffer.from(await vscode.workspace.fs.readFile(uri));
      })().catch(() => undefined);
      this.inspections.set(fileKey, inspection);
      while (this.inspections.size > 4) this.inspections.delete(this.inspections.keys().next().value!);
    }
    const bytes = await inspection;
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    if (epoch !== this.epoch || document.version !== version || document.isDirty) throw new vscode.CancellationError();
    const riskKey = `${fileKey}:${position.line}`;
    if (!this.inspectedRisks.has(riskKey)) {
      this.inspectedRisks.set(riskKey, bytes ? macroEncodingRisk(bytes, text, position) : undefined);
      while (this.inspectedRisks.size > 128) this.inspectedRisks.delete(this.inspectedRisks.keys().next().value!);
    }
    const risk = this.inspectedRisks.get(riskKey);
    if (!risk) return original;
    this.knownRiskFiles.add(uri.toString());
    while (this.knownRiskFiles.size > 32) this.knownRiskFiles.delete(this.knownRiskFiles.values().next().value!);
    if (!this.enabled(uri)) {
      this.setIssue(uri, vscode.l10n.t("A GB-encoded macro definition has a byte-offset mismatch. Enable cInsight.clangd.macroEncodingFallback to attempt to recover missing references and callers."));
      void this.notice.show(uri).catch(() => undefined);
      return original;
    }
    if (!client) return original;
    try {
      const recovered = await this.recover(client, uri, risk, epoch, token);
      if (epoch !== this.epoch || document.version !== version || document.isDirty) throw new vscode.CancellationError();
      this.setIssue(uri, undefined);
      return mergeMacroReferences(original, recovered, uri.toString(), risk, includeDeclaration)
        .filter(item => !isPrivateMacroDocument(item.uri));
    } catch {
      if (token?.isCancellationRequested || epoch !== this.epoch) throw new vscode.CancellationError();
      runtimeDiagnostics.increment("clangd.macroEncoding.failed");
      this.setIssue(uri, vscode.l10n.t("Macro encoding fallback could not verify or query the disk macro identity. The original clangd results are retained; refresh to retry."));
      return original;
    }
  }

  private enabled(uri: vscode.Uri): boolean {
    return vscode.workspace.getConfiguration("cInsight.clangd", uri).get<boolean>("macroEncodingFallback", false);
  }

  private setIssue(uri: vscode.Uri, message: string | undefined): void {
    const key = uri.toString();
    if (this.issues.get(key) === message) return;
    if (message) {
      this.issues.set(key, message);
      while (this.issues.size > 32) this.issues.delete(this.issues.keys().next().value!);
    } else this.issues.delete(key);
    this.emitter.fire();
  }

  private async recover(client: LanguageClient, uri: vscode.Uri, risk: MacroEncodingRisk, epoch: number,
    token?: vscode.CancellationToken): Promise<Location[]> {
    const key = `${epoch}:${uri}:${risk.position.line}:${risk.position.character}:${risk.name}`;
    const cached = this.completed.get(key);
    if (cached) {
      this.completed.delete(key); this.completed.set(key, cached);
      runtimeDiagnostics.increment("clangd.macroEncoding.cacheHits");
      return cached;
    }
    let query = this.pending.get(key);
    if (query?.source.token.isCancellationRequested) query = undefined;
    if (!query) {
      const source = new vscode.CancellationTokenSource();
      query = { source, observers: 0, settled: false, promise: Promise.resolve([]) };
      const current = query;
      const started = performance.now();
      const timer = setTimeout(() => source.cancel(), this.timeoutMs);
      const work = this.tail.then(() => this.probe(client, uri, risk, epoch, source.token));
      this.tail = work.then(() => undefined, () => undefined);
      query.promise = cancelled(work, source.token).then(locations => {
        if (epoch !== this.epoch || source.token.isCancellationRequested) throw new vscode.CancellationError();
        if (locations.length <= 20_000) {
          this.completed.set(key, locations);
          while (this.completed.size > 32 || [...this.completed.values()].reduce((sum, items) => sum + items.length, 0) > 20_000)
            this.completed.delete(this.completed.keys().next().value!);
        }
        return locations;
      }).finally(() => {
        current.settled = true;
        clearTimeout(timer);
        if (this.pending.get(key) === current) this.pending.delete(key);
        source.dispose();
        runtimeDiagnostics.increment("clangd.macroEncoding.elapsedMs", performance.now() - started);
      });
      this.pending.set(key, query);
    } else runtimeDiagnostics.increment("clangd.macroEncoding.sharedQueries");
    query.observers++;
    try { return await cancelled(query.promise, token); }
    finally {
      query.observers--;
      if (!query.observers && !query.settled) query.source.cancel();
    }
  }

  private async probe(client: LanguageClient, uri: vscode.Uri, risk: MacroEncodingRisk,
    epoch: number, token: vscode.CancellationToken): Promise<Location[]> {
    const check = (): void => {
      if (token.isCancellationRequested || epoch !== this.epoch || this.manager.languageClient !== client || !client.isRunning()) throw new vscode.CancellationError();
    };
    const request = async <T>(method: string, params: unknown): Promise<T> => {
      check();
      const value = await this.transport.request<T>(client, method, params, token);
      check(); return value;
    };
    const params = { textDocument: { uri: uri.toString() }, position: risk.position };
    const info = await request<Array<{ name: string; usr?: string }> | null>("textDocument/symbolInfo", params);
    if (info?.length !== 1 || info[0].name !== risk.name) throw new Error("Unverified macro identity");
    // An engine that already uses disk identity needs no compatibility document.
    if (info[0].usr?.endsWith(`@${risk.diskOffset}@macro@${risk.name}`)) return [];
    const expected = diskMacroUsr(info[0].usr, risk);
    if (!expected) throw new Error("Unsupported macro identity");
    const base = path.basename(uri.fsPath);
    if (/[\r\n"\\]/.test(base)) throw new Error("Unsupported include filename");
    const privateUri = vscode.Uri.file(path.join(path.dirname(uri.fsPath),
      `${path.parse(base).name}.c-insight-macro-${randomUUID()}.h`));
    // A UUID is not a license to shadow a real source file.
    try { await vscode.workspace.fs.stat(privateUri); throw new Error("Private URI collision"); }
    catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error; }
    check();
    const privateString = privateUri.toString(), closeRegistration = registerPrivateMacroDocument(privateString);
    let opened = false;
    try {
      runtimeDiagnostics.increment("clangd.macroEncoding.probes");
      opened = true;
      await client.sendNotification("textDocument/didOpen", { textDocument: { uri: privateString,
        languageId: "cpp", version: 1, text: `#include "${base}"\n;\n#if 0\n${risk.name}\n#endif\n` } });
      const anchor = { textDocument: { uri: privateString }, position: { line: 3, character: 0 } };
      const identity = await request<Array<{ name: string; usr?: string }> | null>("textDocument/symbolInfo", anchor);
      if (identity?.length !== 1 || identity[0].name !== risk.name || identity[0].usr !== expected) throw new Error("Disk macro identity mismatch");
      const definitions = await request<Location | Array<Location | LocationLink> | null>("textDocument/definition", anchor);
      const list = definitions ? Array.isArray(definitions) ? definitions : [definitions] : [];
      if (list.length !== 1) throw new Error("Ambiguous macro definition");
      const definition = list[0], target = "targetUri" in definition ? definition.targetUri : definition.uri;
      const range = "targetUri" in definition ? definition.targetSelectionRange : definition.range;
      if (macroDocumentUriKey(target) !== macroDocumentUriKey(uri.toString()) || range.start.line !== risk.position.line || range.start.character !== risk.position.character ||
        range.end.line !== risk.position.line || range.end.character !== risk.position.character + risk.name.length) throw new Error("Wrong macro definition");
      const locations = await request<Location[] | null>("textDocument/references", { ...anchor, context: { includeDeclaration: true } });
      return (locations ?? []).filter(item => !isPrivateMacroDocument(item.uri));
    } finally {
      try {
        if (opened && this.manager.languageClient === client && client.isRunning())
          await client.sendNotification("textDocument/didClose", { textDocument: { uri: privateString } });
      } finally { closeRegistration(); }
    }
  }
}

function cancelled<T>(work: Promise<T>, token?: vscode.CancellationToken): Promise<T> {
  if (!token) return work;
  if (token.isCancellationRequested) {
    void work.catch(() => undefined);
    return Promise.reject(new vscode.CancellationError());
  }
  return new Promise<T>((resolve, reject) => {
    const subscription = token.onCancellationRequested(() => reject(new vscode.CancellationError()));
    work.then(resolve, reject).finally(() => subscription.dispose());
  });
}
