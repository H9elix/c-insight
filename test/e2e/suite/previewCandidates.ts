import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { PreviewCandidates } from "../../../src/views/previewCandidates";
import { pickCandidate, type CandidateItem } from "../../../src/views/previewCandidatePicker";

async function until(condition: () => boolean, reason: string): Promise<void> {
  const deadline = Date.now() + 6000;
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
  assert(condition(), reason);
}

export async function verifyPreviewCandidates(views: ViewRegistry, analysis: AnalysisService, root: vscode.Uri): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "boards.c"));
  const position = new vscode.Position(1, doc.lineAt(1).text.indexOf("board_init"));
  const definitions = await analysis.definition(doc.uri, position);
  const declarations = await analysis.declaration(doc.uri, position);
  assert.equal(definitions.length, 2);
  const preview = views.preview;
  const internals = preview as unknown as {
    state: {session: number; candidates?: PreviewCandidates};
    receiveMessage(message: {type: string; session: number}): Promise<void>;
  };
  const active = vscode.window.activeTextEditor;
  const send = (type: string, session = internals.state.session) => internals.receiveMessage({type, session});
  const symbols = analysis.workspaceSymbols;
  let searches = 0;
  analysis.workspaceSymbols = (query, token) => {
    assert.equal(query, "board_init"); searches++;
    return symbols.call(analysis, query, token);
  };
  const cancel = new vscode.CancellationTokenSource();
  try {
    const context = {uri: doc.uri, position, definitions, declarations, generation: 600, references: [], callRoots: []};
    views.beginContextPreview(context.generation);
    views.updateContext(context);
    await until(() => !!internals.state.candidates, "Cursor preview did not preserve definitions");
    const trees = [views.references, views.callers, views.callees].map(view => view.getRoots());
    const session = internals.state.session;
    assert.equal(internals.state.candidates?.origin.name, "board_init", "Preview-only demand must retain the word");
    await send("candidatePrevious");
    assert.equal(preview.sessionState()?.uri, definitions[1].uri.toString());
    await preview.showContextLocation(definitions[0], "definition", "late", context.generation);
    assert.equal(preview.sessionState()?.uri, definitions[1].uri.toString());
    await send("toggleLock");
    await send("candidateNext");
    assert.equal(preview.sessionState()?.uri, definitions[0].uri.toString());
    await send("toggleLock");
    assert.equal(searches, 0);
    const contextRow = views.context.getRoots().find(row => row.previewMode === "declaration");
    assert(contextRow);
    await vscode.commands.executeCommand("cInsight.activateTreeLocation", contextRow, "cInsight.context", "preview");
    assert.equal(preview.sessionState()?.mode, "declaration");
    assert.equal(internals.state.candidates?.groups.declaration.length, 1);
    await send("candidateNext", session);
    assert.equal(preview.sessionState()?.mode, "declaration", "An old header must not control a new target");

    const before = preview.sessionState();
    const picking = send("candidateList");
    await until(() => !!internals.state.candidates?.workspaceLoaded, "Missing workspace candidates");
    const list = internals.state.candidates!;
    assert.equal(list.groups.workspace.length, 1);
    assert.equal(list.groups.workspace[0].symbol?.path, "private.c");
    assert(!vscode.workspace.textDocuments.some(d => d.uri.path.endsWith("/private.c")), "Listing must not open candidate files");
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await picking;
    assert.deepEqual(preview.sessionState(), before);
    assert.equal(searches, 1);
    const again = send("candidateList");
    await preview.showLocation(definitions[0], "definition", "board_init");
    await again;
    assert.equal(searches, 1, "Reopening a valid list must reuse the workspace query");
    const picker = vscode.window.createQuickPick<CandidateItem>();
    const choice = pickCandidate(list, definitions[0], cancel.token, undefined, picker);
    assert.equal(picker.items.filter(item => item.kind === vscode.QuickPickItemKind.Separator).length, 3);
    assert.equal(picker.items.filter(item => item.label.includes("$(check)")).length, 1);
    picker.value = "private.c";
    await until(() => picker.activeItems[0]?.row?.group === "workspace", "Native path filter did not focus the matching symbol");
    assert.equal(preview.sessionState()?.uri, definitions[0].uri.toString());
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    assert.equal((await choice)?.row.location.uri.path, vscode.Uri.joinPath(root, "private.c").path);
    const use = {uri: doc.uri, range: doc.getWordRangeAtPosition(position)!};
    await preview.showLocation(use, "reference", "boot");
    await preview.followDefinition(position);
    assert.equal(internals.state.candidates?.groups.definition.length, 2);
    assert.equal(internals.state.candidates?.declarations, undefined);
    assert.equal(searches, 1, "Following a definition must not prefetch workspace symbols");
    const fromSource = send("candidateList");
    await until(() => !!internals.state.candidates?.workspaceLoaded, "No supplemental search after in-preview navigation");
    assert.equal(internals.state.candidates?.groups.declaration.length, 1);
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await fromSource;
    preview.invalidateCandidates();
    assert(!internals.state.candidates?.workspaceLoaded);
    let complete!: () => void;
    const delay = new Promise<void>(resolve => { complete = resolve; });
    let pending: vscode.CancellationToken | undefined;
    analysis.workspaceSymbols = async (_query, token) => { pending = token; await delay; return []; };
    const stale = send("candidateList");
    await until(() => !!pending, "Deferred workspace lookup did not start");
    await preview.showLocation(use, "reference", "new target");
    complete();
    await stale;
    assert(pending?.isCancellationRequested);
    assert.equal(internals.state.candidates, undefined, "Late workspace results must not attach to the next preview");
    assert.equal(preview.sessionState()?.uri, doc.uri.toString());
    assert.equal(vscode.window.activeTextEditor, active);
    [views.references, views.callers, views.callees].forEach((view, i) => assert.equal(view.getRoots(), trees[i]));
    console.log("PREVIEW_CANDIDATES: multi-definition and declaration navigation, exact workspace supplement, native filtering, cancellation, lock and no tree replacement passed");
  } finally {
    analysis.workspaceSymbols = symbols;
    cancel.cancel(); cancel.dispose();
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    if (preview.isLocked) await send("toggleLock");
  }
}
