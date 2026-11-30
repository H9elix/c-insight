import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { AnalysisService } from "../../../src/analysis/analysisService";

/** An older foreground query sends an overlay while a later disk transaction awaits discovery. */
export async function verifySaveOverlap(builtin: BuiltinService, analysis: AnalysisService, root: vscode.Uri, saved: vscode.TextDocument): Promise<void> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "overlap.c"));
  const edit = new vscode.WorkspaceEdit(); edit.replace(document.uri, new vscode.Range(0, 0, 0, document.lineAt(0).text.length), "int unsaved_overlap;");
  assert(await vscode.workspace.applyEdit(edit)); assert(document.isDirty);
  const internals = builtin as unknown as { send(method: string, params: any): Promise<any>; query(method: string, params: any): Promise<any> };
  const send = internals.send;
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  let intercepted = false;
  internals.send = async function (method, params) {
    if (method === "sync" && !intercepted) { intercepted = true; started(); await gate; }
    return send.call(builtin, method, params);
  };
  let waiting: Promise<unknown> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const change = new vscode.WorkspaceEdit(); change.insert(saved.uri, new vscode.Position(0, 0), "/* save overlap */ ");
    assert(await vscode.workspace.applyEdit(change)); assert(await saved.save());
    waiting = analysis.workspaceSymbols("unsaved_overlap");
    await Promise.race([began, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Disk sync was not intercepted")), 10000); })]);
    clearTimeout(timer);
    const earlier = await internals.query("workspace/symbol", { query: "unsaved_overlap" });
    assert.equal(earlier.length, 1);
    release();
    assert.equal(((await waiting) as unknown[]).length, 1, "A disk sync must reapply an overlay sent during its discovery phase");
    assert.equal((await analysis.workspaceSymbols("unsaved_overlap")).length, 1);
  } finally {
    clearTimeout(timer); release(); internals.send = send;
    await waiting?.catch(() => undefined);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }
}
