import { InsightLogger } from "../../../src/diagnostics/logger";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ClangdManager } from "../../../src/clangd/clangdManager";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import { IndexConsent } from "../../../src/builtin/indexConsent";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!predicate() && Date.now() < deadline) await pause(40);
  assert(predicate(), message);
}

export async function run(): Promise<void> {
  const phase = process.env.C_INSIGHT_ONBOARDING_PHASE;
  const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension);
  const api = vscode.window as unknown as Record<string, (...args: any[]) => any>;
  const { showQuickPick, showInformationMessage } = api;
  const lists: string[][] = [];
  let prompts = 0, reloads = 0, upgrades = 0;
  let rebuilds = 0;
  let checkIndex = false;
  let confirmRebuild!: (action: string) => void;
  const answer = new Promise<string>(resolve => { confirmRebuild = resolve; });
  api.showQuickPick = async (items: Promise<vscode.QuickPickItem[]>) => {
    const rows = await items;
    lists.push(rows.map(r => r.label));
    if (rows.some(r => r.kind === vscode.QuickPickItemKind.Separator)) {
      assert.deepEqual(rows.slice(-3).map(r => r.label.replace(/^\$\([^)]+\) /, "")),
        [phase === "select" ? "Select Analysis Engine…" : "Switch Analysis Engine…", "Open Project Diagnostics", "Getting Started"]);
      if (checkIndex) return rows.find(r => r.label.endsWith("Check Built-in Index"));
      return phase === "build" ? rows.find(r => r.label.endsWith("Build Index")) : undefined;
    }
    if (phase === "build") return rows[0];
    if (lists.length === 1) return undefined;
    return lists.length === 2 ? rows[1] : rows[0];
  };
  api.showInformationMessage = async (message: string, ...actions: string[]) => {
    if (message.includes("Built-in Index has been upgraded")) upgrades++;
    if (message.includes("Rebuild the Built-in Index now?")) {
      rebuilds++;
      assert.deepEqual(actions, ["Rebuild Index", "Rebuild Later", "Switch Analysis Engine…"]);
      return phase === "reindex" ? answer : actions[1];
    }
    if (message.includes("Build the Built-in Index")) { prompts++; return actions[phase === "defer" ? 2 : 1]; }
    if (actions.includes("Reload Window")) reloads++;
    return undefined;
  };
  try {
    await extension.activate();
    const runtime = await vscode.commands.executeCommand<{ analysis: AnalysisService; builtin?: BuiltinService; workspaceState: vscode.Memento;
      manager: ClangdManager; views: ViewRegistry; reliabilityStatusBar: { item: vscode.StatusBarItem } }>("cInsight.test.builtinRuntime");
    assert(runtime);
    const { analysis, manager, views, builtin } = runtime;
    const item = runtime.reliabilityStatusBar.item;
    const folder = vscode.workspace.workspaceFolders![0].uri;
    const open = () => vscode.window.showTextDocument(vscode.Uri.joinPath(folder, "main.c"));
    assert.equal(manager.currentState, "stopped");
    if (phase === "select") {
      assert(analysis.awaitingEngine);
      assert.equal(item.command, "cInsight.setup");
      await vscode.commands.executeCommand("cInsight.gettingStarted");
      await until(() => vscode.window.tabGroups.all.some(g => g.tabs.some(t => /Welcome|Getting Started|C Insight/i.test(t.label))), "No walkthrough tab");
      assert.equal(lists.length, 0);
      await open();
      await until(() => lists.length === 1, "No initial engine selection");
      await vscode.commands.executeCommand("cInsight.refresh");
      await pause(150);
      assert.deepEqual(lists, [["clangd", "Built-in Index", "Microsoft C/C++"]]);
      assert.equal(manager.currentState, "stopped");
      assert.equal(vscode.workspace.getConfiguration("cInsight").inspect("engine")?.workspaceValue, undefined);
      await vscode.commands.executeCommand(item.command);
      assert.equal(lists[1].length, 4);
      assert.equal(manager.currentState, "stopped");
      lists.pop();
      await vscode.commands.executeCommand("cInsight.selectEngine");
      assert.deepEqual(lists[2], ["This Workspace Only", "Set as User Default"]);
      const setting = vscode.workspace.getConfiguration("cInsight").inspect("engine");
      assert.equal(setting?.workspaceValue, "builtin"); assert.equal(setting?.globalValue, undefined);
      assert.equal(reloads, 1);
    } else {
      assert(builtin && !analysis.awaitingEngine);
      // Simulate the persisted workspace approval in the isolated test host.
      const rebuild = phase === "reindex" || phase === "defer-rebuild";
      if (rebuild || phase === "upgrade") {
        builtin.consent.allow(); builtin.consent.reset();
        assert.equal(item.text, "$(clock) C Insight: Pending load");
        assert.equal(item.backgroundColor, undefined);
        assert.equal(item.command, "cInsight.setup");
        assert.match((item.tooltip as vscode.MarkdownString).value, /checked on demand/);
        await vscode.commands.executeCommand("cInsight.setup");
        assert(lists.at(-1)?.some(label => label.endsWith("Check Built-in Index")));
        assert.equal(builtin.status.fullScans, 0);
        assert(builtin.consent.needsValidation);
        // Leave one case exercising ordinary demand from a C/C++ editor.
        if (phase !== "defer-rebuild") {
          checkIndex = true;
          await vscode.commands.executeCommand("cInsight.setup");
          checkIndex = false;
          if (rebuild) {
            assert(builtin.status.needsRebuild);
            assert.equal(builtin.status.fullScans, 0);
          } else {
            assert(builtin.status.available && builtin.status.cacheLoaded);
            assert.equal(item.text, "$(check) C Insight");
          }
        }
      }
      const editor = await open();
      assert((await analysis.documentSymbols(editor.document.uri)).length);
      if (rebuild) {
        await until(() => rebuilds === 1, "Missing rebuild notification");
        await vscode.commands.executeCommand("cInsight.refresh");
        await vscode.commands.executeCommand("vscode.provideDocumentSemanticTokens", editor.document.uri);
        await assert.rejects(analysis.workspaceSymbols("fill"), /cancel/i);
        assert.equal(item.text, "C Insight: Rebuild needed");
        assert.equal(builtin.status.fullScans, 0);
        assert.equal(builtin.status.needsRebuild, true);
        assert.equal(rebuilds, 1);
        if (phase === "reindex") {
          confirmRebuild("Rebuild Index");
          await until(() => !!builtin.status.available, "Confirmed rebuild never started");
          assert.equal(builtin.status.fullScans, 1);
        }
      }
      if (phase === "reindex" || phase === "upgrade") {
        assert(!analysis.needsSetup);
        const uri = vscode.Uri.joinPath(folder, "entry.c");
        const field = new vscode.Position(1, "void fill(Entry *p, int id) { p[0].".length);
        const definitions = await analysis.definition(uri, field);
        assert.deepEqual(definitions.map(d => d.uri.toString()), [vscode.Uri.joinPath(folder, "entry.h").toString()]);
        assert.equal((await analysis.references(uri, field, false)).length, 1);
        await builtin.whenIdle();
        await builtin.flush();
        assert.equal(builtin.status.cacheLoaded, phase === "upgrade");
        assert.equal(builtin.status.parsed, phase === "upgrade" ? 0 : 3);
        await builtin.refresh();
        await builtin.flush();
        assert.equal(prompts, 0);
      } else if (!rebuild) {
        assert.equal(item.text, "C Insight: No index built");
        assert.equal(views.callers.getRoots()[1]?.command?.command, "cInsight.builtin.updateIndex");
        await analysis.runSetupAction("cInsight.selectEngine.invalid");
        await vscode.commands.executeCommand("cInsight.refresh");
        await pause(250);
        assert.equal(existsSync(vscode.Uri.joinPath(folder, ".c-insight").fsPath), phase === "old-unapproved");
        assert.equal(builtin.status.needsConsent, true);
        assert.equal(builtin.status.fullScans, 0);
        assert.equal(prompts, 1);
        if (phase === "defer") {
          // VS Code uses in-memory Mementos in extension test hosts. Recreate the gate on the real
          // workspaceState to check persistence independently from the current window's suppression.
          const log = vscode.window.createOutputChannel("Onboarding test");
          const restored = new IndexConsent(runtime.workspaceState, async () => false, new InsightLogger(log));
          try {
            assert(restored.required);
            restored.suggest(); await pause(100);
            assert.equal(prompts, 1);
          } finally { restored.dispose(); log.dispose(); }
        }
        if (phase === "build") {
          await vscode.commands.executeCommand("cInsight.setup");
          await until(() => !!builtin.status.available, "Build action unavailable");
          await builtin.flush();
          assert.equal(item.command, "cInsight.openProjectDiagnostics");
          assert(!analysis.needsSetup);
          assert.equal(builtin.status.fullScans, 1);
        }
      }
    }
    assert.equal(upgrades, phase === "reindex" ? 1 : 0);
    assert.equal(rebuilds, phase === "reindex" || phase === "defer-rebuild" ? 1 : 0);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    console.log("ONBOARDING:", phase, "passed");
  } finally {
    api.showQuickPick = showQuickPick;
    api.showInformationMessage = showInformationMessage;
  }
}
