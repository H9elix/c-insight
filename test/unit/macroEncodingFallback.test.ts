import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";
import ts from "typescript";
import iconv from "iconv-lite";
import * as model from "../../src/clangd/macroEncodingModel";
import * as privateDocuments from "../../src/clangd/privateMacroDocuments";
import { runtimeDiagnostics } from "../../src/diagnostics/runtimeDiagnostics";
import * as documentEvents from "../../src/utils/documentEvents";

class Emitter {
  listeners = new Set<(...args: any[]) => void>();
  event = (listener: (...args: any[]) => void) => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
  fire = (...args: any[]) => { for (const listener of this.listeners) listener(...args); };
  dispose() { this.listeners.clear(); }
}
class CancellationError extends Error { constructor() { super("Cancelled"); } }
class CancellationTokenSource {
  private emitter = new Emitter();
  token = { isCancellationRequested: false, onCancellationRequested: this.emitter.event };
  cancel() { this.token.isCancellationRequested = true; this.emitter.fire(); }
  dispose() { this.emitter.dispose(); }
}
class FileSystemError extends Error { constructor(readonly code: string) { super(code); } }
const requireNative = createRequire(__filename);
const compiled = (file: string) => ts.transpileModule(readFileSync(`src/clangd/${file}.ts`, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
const fallbackCode = compiled("macroEncodingFallback"), noticeCode = compiled("macroEncodingNotice");
const guidedCode = compiled("../configuration/guidedSetting");
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(options: { enabled?: boolean; timeout?: number; store?: Map<string, boolean>; folders?: number } = {}) {
  const uri = { scheme: "file", fsPath: "/test/a.h", toString: () => "file:///test/a.h" };
  const text = "/* 中文注释 */\n#define CHECK(p) (p)\n";
  const bytes = iconv.encode(text, "gbk"), position = { line: 1, character: 9 };
  const risk = model.macroEncodingRisk(bytes, text, position)!;
  const document = { uri, text, version: 1, isClosed: false, isDirty: false, lineCount: 3,
    lineAt: (line: number) => ({ text: document.text.split("\n")[line] }), getText: () => document.text };
  const f = { enabled: options.enabled ?? true, reads: 0, notifications: [] as Array<{ method: string; params: any }>,
    requests: [] as Array<{ method: string; params: any }>, messages: [] as string[], buttons: [] as string[][],
    choice: undefined as string | undefined, updates: [] as any[], commands: [] as any[], errors: [] as string[],
    wrongIdentity: false, wrongDefinition: false, writeFailure: false, disposed: false,
    locations: undefined as any[] | undefined,
    wait: undefined as Promise<void> | undefined };
  const changed = new Emitter(), configured = new Emitter(), state = new Emitter(), index = new Emitter(), saved = new Emitter();
  const store = options.store ?? new Map<string, boolean>();
  const folder = { uri: { toString: () => "file:///test" } };
  const vscode = {
    EventEmitter: Emitter, CancellationError, CancellationTokenSource, FileSystemError,
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 }, l10n: { t: (text: string) => text },
    Uri: { joinPath: () => ({ scheme: "file", fsPath: "/test/.vscode/settings.json" }), file: (file: string) => ({ fsPath: file, toString: () => `file://${file}` }) },
    commands: { executeCommand: async (...args: any[]) => { f.commands.push(args); } },
    window: { showWarningMessage: async (text: string, ...buttons: string[]) => { f.messages.push(text); f.buttons.push(buttons); return f.choice; },
      showQuickPick: async (items: unknown[]) => items[0],
      showInformationMessage: async () => undefined,
      showErrorMessage: async (text: string) => { f.errors.push(text); } },
    workspace: {
      textDocuments: [document], workspaceFolders: Array(options.folders ?? 1).fill(folder),
      getWorkspaceFolder: () => (options.folders === 0 ? undefined : folder),
      fs: { stat: async (file: any) => { if (file === uri) return { size: bytes.length }; throw new FileSystemError("FileNotFound"); },
        readFile: async () => { f.reads++; return bytes; } },
      getConfiguration: () => ({ get: () => f.enabled, inspect: () => ({workspaceFolderValue: f.enabled, workspaceValue: f.enabled}),
        update: async (...args: any[]) => { if (f.writeFailure) throw new Error("read-only"); f.updates.push(args); f.enabled = true; } }),
      onDidChangeTextDocument: changed.event, onDidSaveTextDocument: saved.event,
      onDidCreateFiles: new Emitter().event, onDidDeleteFiles: new Emitter().event, onDidRenameFiles: new Emitter().event,
      onDidChangeConfiguration: configured.event,
      createFileSystemWatcher: () => ({ dispose() {}, onDidChange: new Emitter().event, onDidCreate: new Emitter().event, onDidDelete: new Emitter().event }),
    },
  };
  const load = (code: string): any => {
    const module = { exports: {} };
    runInNewContext(code, { module, exports: module.exports, Buffer, performance, setTimeout, clearTimeout,
      require: (id: string) => id === "vscode" ? vscode : id === "./macroEncodingModel" ? model :
        id === "./privateMacroDocuments" ? privateDocuments : id === "../diagnostics/runtimeDiagnostics" ? { runtimeDiagnostics } :
          id === "../utils/documentEvents" ? documentEvents : id === "../configuration/guidedSetting" ? load(guidedCode)
            : id === "./macroEncodingNotice" ? load(noticeCode) : requireNative(id) });
    return module.exports;
  };
  const client = { isRunning: () => !f.disposed, sendNotification: async (method: string, params: any) => { f.notifications.push({ method, params }); } };
  const manager = { languageClient: client, onDidChangeState: state.event, onDidChangeIndexProgress: index.event };
  const location = (file: string, line: number, character = 0) => ({ uri: file, range: { start: { line, character }, end: { line, character: character + 5 } } });
  const definition = location(uri.toString(), 1, 8), use = location("file:///test/a.c", 5);
  const service = new (load(fallbackCode).MacroEncodingFallback)(manager, {
    request: async (_client: any, method: string, params: any, token: any) => {
      f.requests.push({ method, params });
      if (token.isCancellationRequested) throw new CancellationError();
      if (method.endsWith("symbolInfo")) return [{ name: "CHECK", usr: `c:a.h@${params.textDocument.uri === uri.toString() ? risk.utf8Offset : f.wrongIdentity ? 999 : risk.diskOffset}@macro@CHECK` }];
      if (method.endsWith("definition")) return [f.wrongDefinition ? { ...definition, uri: "file:///other/a.h" } : definition];
      if (f.wait) await new Promise<void>((resolve, reject) => {
        const subscription = token.onCancellationRequested(() => reject(new CancellationError()));
        f.wait!.then(resolve, reject).finally(() => subscription.dispose());
      });
      return f.locations ?? [use, location(params.textDocument.uri, 3)];
    },
  }, { workspaceState: { get: (key: string) => store.get(key), update: async (key: string, value: boolean) => { store.set(key, value); } } }, options.timeout ?? 10_000);
  return { f, service, uri, position, document, definition, use, changed, configured, manager, state, index, store,
    query: (include = false, original: any[] = [], token?: any) => service.references(uri, position, include, original, token) };
}

describe("clangd macro encoding fallback and notices", () => {
  it("does no file I/O or extra RPCs for ordinary symbols", async () => {
    const t = fixture(); t.document.text = "int function_name();\n";
    await t.service.references(t.uri, { line: 0, character: 5 }, false, []);
    assert.equal(t.f.reads, 0); assert.equal(t.f.requests.length, 0); t.service.dispose();
  });
  it("when disabled only caches file inspection and shows one performance notice", async () => {
    const t = fixture({ enabled: false });
    await t.query(); await t.query(); await flush();
    assert.equal(t.f.reads, 1); assert.equal(t.f.requests.length, 0); assert.equal(t.f.messages.length, 1);
    assert.match(t.f.messages[0], /performance/); t.service.dispose();
  });
  it("shares concurrent queries and caches successful results across include-declaration modes", async () => {
    const t = fixture();
    const [a, b] = await Promise.all([t.query(false, [t.definition]), t.query(true, [t.definition])]);
    assert.deepEqual(a, [t.use]); assert.deepEqual(b, [t.definition, t.use]);
    await t.query(); assert.equal(t.f.requests.length, 4);
    assert.equal(t.f.notifications.length, 2);
    const text = t.f.notifications[0].params.textDocument.text;
    assert.match(text, /#if 0\nCHECK\n#endif/); assert.equal(t.f.notifications[1].method, "textDocument/didClose");
    t.service.dispose();
  });
  it("rejects same-name macros with a wrong identity or definition, retaining original results", async () => {
    for (const key of ["wrongIdentity", "wrongDefinition"] as const) {
      const t = fixture(); t.f[key] = true;
      assert.deepEqual(await t.query(false, [t.use]), [t.use]);
      assert(t.service.issue(t.uri)); assert.equal(t.f.notifications.at(-1)?.method, "textDocument/didClose");
      t.service.dispose();
    }
  });
  it("returns every location above the cache budget, but does not cache the oversized result", async () => {
    const t = fixture();
    t.f.locations = Array.from({ length: 20_001 }, (_, line) => ({ ...t.use,
      range: { start: { line, character: 0 }, end: { line, character: 5 } } }));
    assert.equal((await t.query()).length, 20_001);
    assert.equal((await t.query()).length, 20_001);
    assert.equal(t.f.requests.length, 8); t.service.dispose();
  });
  it("does not cancel pending macro queries or discard cached results on output writes", async () => {
    const t = fixture();
    const output = {document: {uri: {scheme: "output"}}};
    let release!: () => void;
    t.f.wait = new Promise(resolve => { release = resolve; });
    const result = t.query();
    await flush();
    t.changed.fire(output);
    release();
    assert.deepEqual(await result, [t.use]);
    const requests = t.f.requests.length;
    t.changed.fire(output);
    assert.deepEqual(await t.query(), [t.use]);
    assert.equal(t.f.requests.length, requests);
    t.service.dispose();
  });
  it("never uses old disk identity for unsaved definitions and invalidates without querying", async () => {
    const t = fixture(); await t.query(); const before = t.f.requests.length;
    t.document.isDirty = true; t.changed.fire({ document: t.document });
    assert.equal(t.f.requests.length, before); assert.deepEqual(await t.query(), []);
    assert.match(t.service.issue(t.uri), /unsaved/);
    t.document.isDirty = false; t.document.version++; t.changed.fire({ document: t.document });
    await t.query(); assert.equal(t.f.requests.length, before + 4); t.service.dispose();
  });
  it("cancelling one observer does not cancel the other observer", async () => {
    const t = fixture(), source = new CancellationTokenSource();
    let release!: () => void; t.f.wait = new Promise(resolve => { release = resolve; });
    const a = t.query(false, [], source.token), b = t.query();
    await flush(); source.cancel(); await assert.rejects(a, /Cancelled/);
    release(); assert.deepEqual(await b, [t.use]); assert.equal(t.f.requests.length, 4); t.service.dispose();
  });
  it("times out and closes the private document, without caching failure", async () => {
    const t = fixture({ timeout: 25 }); t.f.wait = new Promise(() => {});
    assert.deepEqual(await t.query(false, [t.use]), [t.use]); await flush();
    assert.equal(t.f.notifications.at(-1)?.method, "textDocument/didClose");
    t.f.wait = undefined; await t.query(); assert.equal(t.f.requests.length, 8); t.service.dispose();
  });
  it("cancels in-flight work and closes its document when a source change invalidates it", async () => {
    const t = fixture(); t.f.wait = new Promise(() => {});
    const result = t.query(); await flush(); t.changed.fire({ document: t.document });
    await assert.rejects(result, /Cancelled/); await flush();
    assert.equal(t.f.notifications.at(-1)?.method, "textDocument/didClose"); t.service.dispose();
  });
  it("invalidates on configuration changes, index completion and engine restart without querying", async () => {
    const t = fixture(); await t.query();
    for (const invalidate of [
      () => t.configured.fire({ affectsConfiguration: (key: string) => key === "cInsight.clangd.macroEncodingFallback" }),
      () => { t.index.fire({ status: "indexing" }); t.index.fire({ status: "idle" }); },
      () => t.state.fire("restarting"),
    ]) {
      const before = t.f.requests.length; invalidate(); assert.equal(t.f.requests.length, before);
      await t.query(); assert.equal(t.f.requests.length, before + 4);
    }
    t.service.dispose();
  });
  it("cleans up when all observers cancel, and never flags a previously unknown dirty macro", async () => {
    const t = fixture(), source = new CancellationTokenSource();
    t.f.wait = new Promise(() => {});
    const result = t.query(false, [], source.token); await flush(); source.cancel();
    await assert.rejects(result, /Cancelled/); await flush();
    assert.equal(t.f.notifications.at(-1)?.method, "textDocument/didClose"); t.service.dispose();
    const dirty = fixture(); dirty.document.isDirty = true;
    await dirty.query(); assert.equal(dirty.service.issue(dirty.uri), undefined);
    assert.equal(dirty.f.reads, 0); dirty.service.dispose();
  });
  it("offers the narrowest project scope first, including multi-root projects", async () => {
    for (const folders of [1, 2]) {
      const t = fixture({ enabled: false, folders }); t.f.choice = "Enable Fallback…";
      await t.query(); await flush();
      assert.deepEqual(t.f.updates, [["macroEncodingFallback", true, folders === 1 ? 2 : 3]]);
      assert.equal(t.f.requests.length, 0); t.service.dispose();
    }
  });
  it("persists opt-out, opens settings, and reports configuration write failures", async () => {
    const t = fixture({ enabled: false }); t.f.choice = "Do Not Remind for This Workspace";
    await t.query(); await flush(); t.service.dispose();
    const next = fixture({ enabled: false, store: t.store }); await next.query(); await flush();
    assert.equal(next.f.messages.length, 0); next.service.dispose();
    const settings = fixture({ enabled: false, folders: 0 }); settings.f.choice = "Open Settings";
    await settings.query(); await flush();
    assert.deepEqual(settings.f.commands, [["workbench.action.openSettings", "cInsight.clangd.macroEncodingFallback"]]);
    assert(!settings.f.buttons[0].includes("Enable Fallback…")); settings.service.dispose();
    const failure = fixture({ enabled: false }); failure.f.choice = "Enable Fallback…"; failure.f.writeFailure = true;
    await failure.query(); await flush(); assert.equal(failure.f.errors.length, 1); assert(!failure.f.enabled); failure.service.dispose();
  });
});
