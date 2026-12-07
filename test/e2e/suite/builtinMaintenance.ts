import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";

export async function verifyIndexMaintenance(builtin: BuiltinService, analysis: AnalysisService, views: ViewRegistry): Promise<void> {
  await builtin.refresh();
  const state = JSON.stringify(views.preview.sessionState()), queries = analysis.requestTimingStats().measured;
  const committedRebuilds: Array<NonNullable<AnalysisService["sourceIndexStatus"]>> = [];
  const indexListener = builtin.onDidChange(stats => {
    if (stats.updateMode === "rebuild" && stats.available && !stats.updating && !stats.updateError) committedRebuilds.push({ ...stats });
  });
  let events = 0;
  const listener = views.callers.onDidChangeTreeData(() => { events++; });
  const api = vscode.window as unknown as { showWarningMessage: (...args: any[]) => any };
  const warning = api.showWarningMessage;
  let confirmed = false, confirmations = 0;
  api.showWarningMessage = (message: string, options: any, ...items: string[]) => {
    if (options?.modal && message.includes("rebuild the Tree-sitter index")) { confirmations++; return Promise.resolve(confirmed ? items[0] : undefined); }
    return warning.call(vscode.window, message, options, ...items);
  };
  try {
    const scans = builtin.status.fullScans!;
    assert.equal(await vscode.commands.executeCommand("cInsight.builtin.updateIndex"), true);
    assert.equal(builtin.status.fullScans, scans + 1); assert.equal(builtin.status.parsed, 0);
    const generation = builtin.status.generation;
    assert.equal(await vscode.commands.executeCommand("cInsight.builtin.rebuildIndex"), false);
    assert.equal(confirmations, 1); assert.equal(builtin.status.generation, generation); assert.equal(builtin.status.fullScans, scans + 1);
    confirmed = true;
    assert.equal(await vscode.commands.executeCommand("cInsight.builtin.rebuildIndex"), true);
    assert.equal(confirmations, 2);
    // Late filesystem notifications may already have committed an incremental
    // follow-up. Assert the actual forced generation, not a timing-dependent last batch.
    const rebuilt = committedRebuilds.find(stats => stats.generation! > generation!); assert(rebuilt);
    assert.equal(rebuilt.reused, 0); assert.equal(rebuilt.parsed, rebuilt.files);
    assert(builtin.status.generation! > generation!);
    assert.equal(views.presentationFlags()["cInsight.treeSitterEngine"], true);
    assert.equal(views.presentationFlags()["cInsight.clangdEngine"], false);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    const pending = [...views.status.getRoots()], actions: string[] = [];
    while (pending.length) { const node = pending.pop()!; if (node.command) actions.push(node.command.command); pending.push(...(node.children ?? [])); }
    assert(actions.includes("cInsight.builtin.updateIndex")); assert(actions.includes("cInsight.builtin.rebuildIndex"));
    assert(!actions.includes("cInsight.index.refresh")); assert(!actions.includes("cInsight.restartClangd"));
    assert.equal(analysis.requestTimingStats().measured, queries, "Index-only commands must not issue semantic view queries");
    assert.equal(events, 0, "Index-only commands must not repaint callers");
    assert.equal(JSON.stringify(views.preview.sessionState()), state);
    const legacyScans = builtin.status.fullScans!;
    assert.equal(await vscode.commands.executeCommand("cInsight.index.refresh"), true);
    assert.equal(builtin.status.fullScans, legacyScans + 1);
    const internals = builtin as unknown as { send(method: string, params: any): Promise<any> }, send = internals.send;
    let release!: () => void, began!: () => void;
    const gate = new Promise<void>(r => { release = r; }), started = new Promise<void>(r => { began = r; });
    const modes: boolean[] = [];
    internals.send = async function (method, params) {
      if (method === "sync") {
        if (params.mode === "full") modes.push(params.rebuild);
        if (modes.length === 1 && params.mode === "full") { began(); await gate; }
      }
      return send.call(builtin, method, params);
    };
    try {
      const update = builtin.refresh(); assert.equal(builtin.refresh(), update); await started;
      const rebuild = builtin.rebuild(); assert.equal(builtin.rebuild(), rebuild); assert.equal(builtin.refresh(), rebuild);
      assert((await analysis.workspaceSymbols("report")).length > 0, "A queued rebuild must not block ordinary queries");
      assert.deepEqual(modes, [false]); release(); await Promise.all([update, rebuild]); assert.deepEqual(modes, [false, true]);
    } finally { release(); internals.send = send; await builtin.whenIdle(); }
    await builtin.flush(); assert(builtin.status.cacheSaved);
    console.log("TREE_SITTER_MAINTENANCE: real update/rebuild commands, confirmation/cancel, hidden legacy dispatch, queued/coalesced builds, retained views and snapshot persistence passed.");
  } finally { api.showWarningMessage = warning; listener.dispose(); indexListener.dispose(); }
}
