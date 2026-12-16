import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { TreeNode } from "../../../src/views/treeNode";
import type { CallNode } from "../../../src/models/types";
import type { HierarchyTreeState } from "../../../src/utils/hierarchyTreeState";

export async function verifyNonblocking(builtin: BuiltinService, analysis: AnalysisService, views: ViewRegistry, root: vscode.Uri, status: vscode.StatusBarItem): Promise<void> {
  const uri = vscode.Uri.joinPath(root, "background-query.c");
  const anchor = vscode.Uri.joinPath(root, "background-anchor.c");
  await vscode.workspace.fs.writeFile(anchor, Buffer.from("void background_anchor(void) {}\n"));
  await vscode.workspace.fs.writeFile(uri, Buffer.from("void background_old(void) { background_anchor(); }\n"));
  await builtin.refresh();
  const oldLocation = (await analysis.definition(uri, new vscode.Position(0, 5)))[0]; assert(oldLocation);
  const callInternals = views as unknown as {
    callTreeNode(node: CallNode, direction: "incoming", ancestors: string[], depth: number): TreeNode;
    releaseCallChildren(node: TreeNode, direction: "incoming"): void;
    callTreeState: { incoming: HierarchyTreeState };
  };
  const previousRoots = views.callers.getRoots(), previousBudget = callInternals.callTreeState.incoming.loadedNodes;
  const callRoot = callInternals.callTreeNode((await analysis.prepareCallHierarchy(anchor, new vscode.Position(0, 5)))[0], "incoming", [], 0);
  views.callers.setRoots([callRoot]);
  assert.equal((await views.callers.getChildren(callRoot))[0].label, "background_old");
  const internals = builtin as unknown as { send(method: string, params: any): Promise<any> }, send = internals.send;
  let release!: () => void, started!: () => void, intercepted = false;
  const gate = new Promise<void>(resolve => { release = resolve; }), began = new Promise<void>(resolve => { started = resolve; });
  internals.send = async function (method, params) {
    if (method === "sync" && !intercepted) { intercepted = true; started(); await gate; }
    return send.call(builtin, method, params);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = JSON.stringify(views.preview.sessionState());
  let callEvents = 0;
  const listener = views.callers.onDidChangeTreeData(() => { callEvents++; });
  try {
    let changed = false;
    const changes = builtin.onDidInvalidate(() => { changed = true; });
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from("void background_new(void) { background_anchor(); }\n"));
      const deadline = Date.now() + 5000;
      while (!changed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert(changed, "File watcher did not deliver source update");
    } finally { changes.dispose(); }
    const oldQuery = analysis.workspaceSymbols("background_old");
    await Promise.race([began, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Background sync did not start")), 10000); })]);
    clearTimeout(timer);
    const old = await Promise.race([oldQuery, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Host query waited for background sync")), 2000); })]);
    clearTimeout(timer); assert.equal(old.length, 1); assert(builtin.status.available);
    const lastBuild = builtin.status.timings?.build;
    assert.equal(builtin.status.progress?.operation, "incremental");
    assert.doesNotMatch(status.text, /sync~spin/, "Short saves should stay quiet");
    const background = () => status.backgroundColor?.id;
    assert.equal(background(), undefined);
    const deadline = Date.now() + 3500;
    while (!status.text.includes("sync~spin") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(status.text, "$(sync~spin) C Insight: Indexing · Scanning files");
    assert.equal(background(), "statusBarItem.warningBackground");
    assert.equal(status.command, "cInsight.openProjectDiagnostics");
    assert.match((status.tooltip as vscode.MarkdownString).value, /Scanning files · 0:0[1-3]/);
    assert.match((status.tooltip as vscode.MarkdownString).value, /previous index/);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    assert(views.status.getRoots().some(node => node.children?.some(child => child.label === "Index progress")));
    assert.equal((await analysis.workspaceSymbols("background_new")).length, 0);
    await assert.rejects(views.preview.showLocation(oldLocation, "definition", "stale"), /changed/);
    await assert.rejects(Promise.resolve(vscode.commands.executeCommand("cInsight.openLocation", oldLocation)), /changed/);
    assert.equal(JSON.stringify(views.preview.sessionState()), state, "Rejected stale preview must not erase the current target");
    const eventsBeforeCommit = callEvents, queries = analysis.requestTimingStats().measured;
    release(); await builtin.whenIdle();
    assert.doesNotMatch(status.text, /sync~spin/);
    assert.equal(background(), undefined);
    assert.equal(builtin.status.timings?.build, lastBuild);
    assert.match((status.tooltip as vscode.MarkdownString).value, /Last incremental update:/);
    assert.equal(analysis.requestTimingStats().measured, queries, "Commit must not issue automatic analysis queries");
    assert.equal(callEvents, eventsBeforeCommit, "Commit must invalidate caches without repainting the tree");
    assert.equal(JSON.stringify(views.preview.sessionState()), state, "Commit must not change Code Preview");
    assert.equal(callRoot.children?.[0].label, "background_old", "Commit must retain the displayed loaded branch");
    const queriesBeforePaint = analysis.requestTimingStats().measured;
    assert.equal((await views.callers.getChildren(callRoot))[0].label, "background_old", "Description-only repaint must keep loaded results");
    assert.equal(analysis.requestTimingStats().measured, queriesBeforePaint);
    views.callers.prepareExpansion(callRoot);
    assert.equal((await views.callers.getChildren(callRoot))[0].label, "background_new", "Explicit re-expansion must not reuse a committed generation's stale branch");
    assert.equal(callInternals.callTreeState.incoming.loadedNodes, previousBudget + 2, "Replacing children must release the old node budget");
    const queriesAfterExpand = analysis.requestTimingStats().measured;
    await views.callers.getChildren(callRoot);
    assert.equal(analysis.requestTimingStats().measured, queriesAfterExpand, "Unchanged-generation children remain cached");
    assert.equal((await analysis.workspaceSymbols("background_new")).length, 1);
    assert.equal((await analysis.workspaceSymbols("background_old")).length, 0);
    const normalSend = internals.send; let attempts = 0;
    internals.send = async function (method, params) {
      if (method === "sync") { attempts++; throw new Error("injected host build failure"); }
      return normalSend.call(builtin, method, params);
    };
    builtin.invalidate();
    assert.equal((await analysis.workspaceSymbols("background_new")).length, 1);
    await assert.rejects(builtin.whenIdle(), /injected host build failure/);
    assert(builtin.status.available); assert(builtin.status.updateError);
    assert.equal(builtin.status.progress, undefined);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    assert.equal(status.text, "$(warning) C Insight: 1 issue");
    assert.equal(background(), "statusBarItem.warningBackground");
    assert.equal(status.command, "cInsight.setup");
    assert.match((status.tooltip as vscode.MarkdownString).value, /Index update failed/);
    assert.equal(builtin.status.timings?.build, lastBuild);
    assert.equal((await analysis.workspaceSymbols("background_new")).length, 1);
    assert(builtin.status.updateError, "Worker replies must not erase a host-side update failure");
    assert.equal(attempts, 1, "Ordinary browsing must not repeatedly retry the failed build");
    internals.send = normalSend; await builtin.refresh(); assert.equal(builtin.status.updateError, undefined);
    assert.equal(status.text, "$(check) C Insight");
    assert.equal(background(), undefined);
    assert.equal(status.command, "cInsight.openProjectDiagnostics");
    for (const name of ["background_second", "background_third"]) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(`void ${name}(void) { background_anchor(); }\n`));
      await builtin.refresh();
      views.callers.prepareExpansion(callRoot);
      assert.equal((await views.callers.getChildren(callRoot))[0].label, name);
      assert.equal(callInternals.callTreeState.incoming.loadedNodes, previousBudget + 2, "Repeated generation changes must not exhaust the tree budget");
    }
    console.log("BUILTIN_INDEX_NONBLOCKING: host queries use committed results during sync; commit causes no queries/tree repaint; stale preview/editor targets are rejected.");
  } finally {
    clearTimeout(timer); release(); internals.send = send; listener.dispose();
    callInternals.releaseCallChildren(callRoot, "incoming");
    callInternals.callTreeState.incoming.release(1, [callRoot.callKey!]);
    views.callers.setRoots(previousRoots);
    // The isolated runner removes the whole fixture after the suite. Avoid a late
    // watcher deletion event contaminating the following single-file save check.
    await builtin.whenIdle();
  }
}
