import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import * as ids from "../../src/ids";
import { emptyBuiltinStats } from "../../src/builtin/model";
import * as indexProgress from "../../src/builtin/indexProgress";
import { matchesPaneCondition } from "../../src/combined/combinedModel";

const compiled = ts.transpileModule(readFileSync("src/commands/builtinIndexCommands.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const presentation = ts.transpileModule(readFileSync("src/diagnostics/builtinProgressPresentation.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function fixture() {
  const reports: string[] = [];
  const listeners = new Set<(event: unknown) => void>();
  const commands = new Map<string, () => Promise<boolean>>(), calls: string[] = [], messages: Array<{ kind: string; text: string }> = [], progress: any[] = [];
  const state = { engine: "builtin", folders: [{}] as unknown[], confirm: undefined as string | undefined };
  let operation = async () => {}, answerError = async () => undefined as string | undefined;
  const analysis = { get analysisEngine() { return state.engine; }, sourceIndexStatus: { ...emptyBuiltinStats(), state: "ready", files: 3, cacheMode: "project", persistence: "pending" } as any,
    onDidChangeSourceIndexProgress: (fn: (event: unknown) => void) => { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; },
    refreshSourceIndex: async () => { calls.push("update"); await operation(); }, rebuildSourceIndex: async () => { calls.push("rebuild"); await operation(); } };
  const vscode = { l10n: { t: (s: string, args: Record<string, unknown> = {}) => s.replace(/\{([^}]+)\}/g, (_m, key: string) => String(args[key])) },
    workspace: { get workspaceFolders() { return state.folders; } }, ProgressLocation: { Notification: 15 },
    commands: { executeCommand: async (id: string) => { calls.push(id); } },
    window: {
      showInformationMessage: async (text: string) => { messages.push({ kind: "info", text }); },
      showWarningMessage: async (text: string, options?: { modal?: boolean }) => { messages.push({ kind: options?.modal ? "confirm" : "warning", text }); return options?.modal ? state.confirm : undefined; },
      showErrorMessage: (text: string) => { messages.push({ kind: "error", text }); return answerError(); },
      withProgress: async (options: unknown, task: (progress: unknown) => Promise<void>) => {
        progress.push(options); await task({ report: ({ message }: { message: string }) => reports.push(message) });
      },
    } };
  const module = { exports: {} as any };
  const ui = {};
  runInNewContext(presentation, { exports: ui, require: (id: string) => id === "vscode" ? vscode : indexProgress });
  runInNewContext(compiled, { module, exports: module.exports, require: (id: string) => {
    if (id === "../diagnostics/builtinProgressPresentation") return ui;
    if (id === "vscode") return vscode; if (id === "../ids") return ids; throw new Error(id);
  } });
  module.exports.registerBuiltinIndexCommands((id: string, fn: () => Promise<boolean>) => commands.set(id, fn), analysis);
  return { state, analysis, calls, messages, progress, reports, listeners, update: commands.get(ids.COMMANDS.BUILTIN_UPDATE_INDEX)!, rebuild: commands.get(ids.COMMANDS.BUILTIN_REBUILD_INDEX)!,
    runWith: (fn: typeof operation) => { operation = fn; }, errorWith: (fn: typeof answerError) => { answerError = fn; } };
}

describe("source-index maintenance command handlers", () => {
  it("reports only the requested pass with elapsed time and disposes the listener", async () => {
    const f = fixture(); f.state.confirm = "Rebuild Index";
    f.runWith(async () => {
      for (const operation of ["check", "rebuild", "incremental"]) for (const emit of f.listeners) {
        emit({ progress: { operation, phase: "files", elapsedMs: 128200,
          files: { completed: 3, total: 8, parsed: 3, reused: 0, skipped: 0 } } });
      }
    });
    assert(await f.rebuild());
    assert.deepEqual(f.reports, ["Rebuilding index 37% · 2:08 · Files processed: 3 / 8"]);
    assert.equal(f.listeners.size, 0);
  });
  it("updates the index only, finishes before persistence, and does not query or refresh results", async () => {
    const f = fixture(); assert.equal(await f.update(), true);
    assert.deepEqual(f.calls, ["update"]); assert.equal(f.progress[0].cancellable, false);
    assert(f.messages.some(m => /background/.test(m.text))); assert(!f.messages.some(m => m.kind === "confirm"));
  });
  it("does nothing when confirmation is cancelled, and coalesces confirmed rebuilds and updates", async () => {
    const f = fixture(); assert.equal(await f.rebuild(), false); assert.equal(f.calls.length, 0);
    f.state.confirm = "Rebuild Index"; let release!: () => void; f.runWith(() => new Promise<void>(r => { release = r; }));
    const first = f.rebuild(); assert.equal(f.rebuild(), first);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(f.update(), first); release(); assert.equal(await first, true);
    assert.deepEqual(f.calls, ["rebuild"]); assert.equal(f.progress.length, 1);
  });
  it("guards the actual running engine and the workspace before showing a confirmation", async () => {
    const f = fixture(); f.state.engine = "clangd"; assert.equal(await f.rebuild(), false);
    f.state.engine = "builtin"; f.state.folders = []; assert.equal(await f.update(), false);
    assert.equal(f.calls.length, 0); assert.equal(f.progress.length, 0); assert(!f.messages.some(m => m.kind === "confirm"));
  });
  it("reports skipped files and memory-only storage together", async () => {
    const f = fixture(); Object.assign(f.analysis.sourceIndexStatus, { cacheMode: "memory", skipped: 2 });
    assert.equal(await f.update(), true); const warning = f.messages.find(m => m.kind === "warning")!;
    assert.match(warning.text, /2 files were skipped/); assert.match(warning.text, /in memory/);
  });
  it("finishes on failure without waiting for the error toast and offers Reload Window for a failed worker", async () => {
    const f = fixture(); let dismiss!: (s: string) => void;
    f.runWith(async () => { throw new Error("worker unavailable"); }); f.analysis.sourceIndexStatus.state = "failed";
    f.errorWith(() => new Promise<string>(r => { dismiss = r; }));
    assert.equal(await f.update(), false); assert.equal(f.calls.length, 1);
    assert.equal(f.listeners.size, 0);
    dismiss("Reload Window"); await Promise.resolve(); assert(f.calls.includes("workbench.action.reloadWindow"));
  });
  it("contributes engine-specific entry points and keeps the legacy restart ID hidden", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    const palette = manifest.contributes.menus.commandPalette;
    assert.equal(palette.find((item: any) => item.command === ids.COMMANDS.INDEX_REFRESH).when, "false");
    const entries = manifest.contributes.menus["view/title"].filter((item: any) => [ids.COMMANDS.RESTART_CLANGD, ids.COMMANDS.BUILTIN_UPDATE_INDEX, ids.COMMANDS.BUILTIN_REBUILD_INDEX, ids.COMMANDS.INDEX_REFRESH].includes(item.command));
    for (const engine of ["clangd", "builtin", "microsoft"]) {
      const visible = entries.filter((item: any) => matchesPaneCondition(item.when, "cInsight.status", { "cInsight.clangdEngine": engine === "clangd", "cInsight.builtinEngine": engine === "builtin" })).map((item: any) => item.command);
      assert.deepEqual(visible, engine === "clangd" ? [ids.COMMANDS.RESTART_CLANGD] : engine === "builtin" ? [ids.COMMANDS.BUILTIN_UPDATE_INDEX, ids.COMMANDS.BUILTIN_REBUILD_INDEX] : []);
    }
  });
});
