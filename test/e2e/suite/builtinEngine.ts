import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ClangdManager } from "../../../src/clangd/clangdManager";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { CallHierarchyRepository } from "../../../src/callHierarchy/callHierarchyRepository";
import type { ProjectFilesExplorer } from "../../../src/projectFiles/projectFilesExplorer";
import { builtinCacheLocation } from "../../../src/builtin/cachePolicy";
import { WorkspaceTextSearch, DEFAULT_SEARCH_BUDGET, type SearchRequest, type SearchFile } from "../../../src/textSearch/workspaceSearch";
import { DEFAULT_SEARCH_OPTIONS } from "../../../src/textSearch/searchModel";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 20000;
  while (!condition() && Date.now() < deadline) await pause(50);
  assert(condition(), message);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension); await extension.activate();
  const runtime = await vscode.commands.executeCommand<{ analysis: AnalysisService; builtin: BuiltinService; manager: ClangdManager; views: ViewRegistry; callRepository: CallHierarchyRepository }>("cInsight.test.builtinRuntime"); assert(runtime);
  const { analysis, builtin, manager, views, callRepository } = runtime;
  assert.equal(analysis.analysisEngine, "tree-sitter"); assert.equal(manager.currentState, "stopped");
  assert.equal(builtin.status.state, "idle", "Activation alone must not scan a project");
  const root = vscode.workspace.workspaceFolders![0].uri;
  const projectFiles = await vscode.commands.executeCommand<ProjectFilesExplorer>("cInsight.test.projectFilesController"); assert(projectFiles);
  await vscode.commands.executeCommand("cInsight.projectFiles.focus");
  const fileState = () => projectFiles.stateForTest() as { dirty: boolean; scanning: boolean; scans: number; files: Array<{ uri: string }> };
  await waitFor(() => !fileState().dirty && !fileState().scanning, "Initial project file listing did not complete");
  const beforeCacheScans = fileState().scans;
  const main = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "main.c"));
  const editor = await vscode.window.showTextDocument(main);
  const position = new vscode.Position(1, main.lineAt(1).text.indexOf("report"));
  editor.selection = new vscode.Selection(position, position);
  const definitions = await analysis.definition(main.uri, position);
  assert.equal(definitions.length, 1); assert.equal(definitions[0].uri.toString(), vscode.Uri.joinPath(root, "api.c").toString());
  const expectedCache = builtinCacheLocation([{ uri: root.toString(), fsPath: root.fsPath }]);
  assert.equal(builtin.status.cacheFile, expectedCache.cacheFile); assert.equal(builtin.status.cacheMode, "project");
  assert.equal((await vscode.workspace.fs.readFile(vscode.Uri.file(expectedCache.cacheFile!))).length > 0, true);
  const sentinel = vscode.Uri.joinPath(root, ".c-insight/index/internal.c");
  await vscode.workspace.fs.writeFile(sentinel, Buffer.from("int internal_cache_symbol; /* CI_INTERNAL_CACHE_MARKER */\n"));
  await pause(1100);
  assert.equal(fileState().scans, beforeCacheScans, "Internal cache creation must not trigger project-file rescans");
  assert.equal((await analysis.workspaceSymbols("internal_cache_symbol")).length, 0);
  projectFiles.refresh(); await waitFor(() => !fileState().dirty && !fileState().scanning, "Project file refresh did not complete");
  assert(fileState().files.every(file => !file.uri.includes("/.c-insight/index/")), "Internal cache must not appear after an explicit file-list refresh");
  const search = new WorkspaceTextSearch(join(extension.extensionPath, "dist/textSearchWorker.js"));
  const request: SearchRequest = { ...DEFAULT_SEARCH_OPTIONS, query: "CI_INTERNAL_CACHE_MARKER", scope: "workspace", include: "", exclude: "", useIgnores: true };
  const searchFiles = async (options: SearchRequest) => {
    const files: SearchFile[] = [];
    await search.run(options, main.uri, DEFAULT_SEARCH_BUDGET, new AbortController().signal, file => files.push(file), () => undefined);
    return files;
  };
  assert.equal((await searchFiles(request)).length, 0, "Default workspace search excludes index files");
  assert.equal((await searchFiles({ ...request, useIgnores: false })).length, 1, "Explicitly disabling ignores keeps search behavior");
  assert.equal((await searchFiles({ ...request, scope: "file" })).length, 0);
  const explicitFile: SearchFile[] = [];
  await search.run({ ...request, scope: "file" }, sentinel, DEFAULT_SEARCH_BUDGET, new AbortController().signal, file => explicitFile.push(file), () => undefined);
  assert.equal(explicitFile.length, 1, "Explicit current-file search remains available inside the index directory");
  const buffer = await vscode.workspace.openTextDocument(sentinel);
  const internalEdit = new vscode.WorkspaceEdit(); internalEdit.insert(buffer.uri, new vscode.Position(0, 0), "// CI_INTERNAL_CACHE_MARKER\n");
  await vscode.workspace.applyEdit(internalEdit);
  assert.equal((await analysis.workspaceSymbols("internal_cache_symbol")).length, 0, "Internal dirty source must not enter index overlays");
  assert.equal((await searchFiles(request)).length, 0, "Dirty cache buffers follow workspace exclusions");
  assert.equal((await searchFiles({ ...request, scope: "open" })).length, 0, "Unopened dirty document must not appear in open-editor search");
  assert.equal((await analysis.references(main.uri, position, false)).length, 2);
  const roots = await analysis.prepareCallHierarchy(main.uri, position); assert.equal(roots[0].raw.name, "report");
  const incoming = await analysis.incomingCalls(roots[0]); assert.equal(incoming[0].fromRanges.length, 2);
  assert.equal((await callRepository.incoming(roots[0]))[0].fromRanges.length, 2);
  const mainRoots = await analysis.prepareCallHierarchy(main.uri, new vscode.Position(1, 4));
  const outgoing = await analysis.outgoingCalls(mainRoots[0]); assert.equal(outgoing[0].fromRanges.length, 2);
  assert.equal(outgoing[0].fromRanges[0].start.line, 1);
  const callerEdit = new vscode.WorkspaceEdit();
  callerEdit.insert(main.uri, new vscode.Position(1, main.lineAt(1).text.indexOf("return")), "report(3); ");
  await vscode.workspace.applyEdit(callerEdit);
  assert.equal((await callRepository.incoming(roots[0]))[0].fromRanges.length, 3, "Explicit queries must invalidate cached call relationships after a dirty-buffer edit");
  assert.equal((await analysis.workspaceSymbols("hidden_from_index")).length, 0);
  await assert.rejects(analysis.prepareTypeHierarchy(main.uri, position), /Tree-sitter/);
  await vscode.commands.executeCommand("cInsight.preview.focus");
  await views.preview.showLocation(definitions[0], "definition", "report");
  assert.equal(views.preview.sessionState()?.uri, definitions[0].uri.toString());
  const preview = views.preview as unknown as { view?: vscode.WebviewView };
  const previewDeadline = Date.now() + 15000;
  while (!preview.view?.webview.html.includes("report") && Date.now() < previewDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert(preview.view?.webview.html.includes("report"), "Real Code Preview must render the source");
  const macro = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "macros.c"));
  const macroRoots = await callRepository.prepare(macro.uri, new vscode.Position(1, 9), undefined, { macroCallers: true });
  const macroCalls = await callRepository.incomingResult(macroRoots[0]);
  assert.equal(macroCalls.macroScope?.name, "ALIAS");
  assert.equal(macroCalls.calls.length, 1); assert.equal(macroCalls.calls[0].from.name, "indirect");
  assert.equal(macroCalls.calls[0].fromRanges[0].start.line, 3);
  await vscode.commands.executeCommand("cInsight.goToDefinition");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "api.c"));
  const edit = new vscode.WorkspaceEdit(); edit.replace(document.uri, new vscode.Range(0, 0, 0, document.lineAt(0).text.length), "int report(int value) { return value + 1; }");
  await vscode.workspace.applyEdit(edit);
  assert.equal((await analysis.definition(main.uri, position)).length, 1);
  const cancellation = new vscode.CancellationTokenSource(); cancellation.cancel();
  await assert.rejects(analysis.definition(main.uri, position, cancellation.token), /cancel/i); cancellation.dispose();
  assert.equal(manager.currentState, "stopped"); assert.equal(manager.languageClient, undefined, "No managed clangd may be created");
  assert.equal(vscode.extensions.getExtension("ms-vscode.cpptools")?.isActive ?? false, false);
  assert(analysis.requestTimingStats().byMethod["tree-sitter/textDocument/definition"]);
  assert(builtin.status.files >= 3); assert(builtin.status.cacheSaved);
  const secondRoot = await mkdtemp(join(tmpdir(), "c-insight-second-root-"));
  try {
    await writeFile(join(secondRoot, "extra.c"), "int extra_root_symbol;\n");
    let added = false;
    const adding = vscode.workspace.onDidChangeWorkspaceFolders(() => { added = true; });
    try {
      assert(vscode.workspace.updateWorkspaceFolders(1, 0, { uri: vscode.Uri.file(secondRoot) }));
      await waitFor(() => added, "Workspace folder addition event did not arrive");
    } finally { adding.dispose(); }
    await waitFor(() => vscode.workspace.workspaceFolders?.length === 2, "Second workspace folder was not added");
    assert.equal((await analysis.workspaceSymbols("extra_root_symbol")).length, 1, `New root was not indexed: ${JSON.stringify(builtin.status)}`);
    const multiple = builtinCacheLocation(vscode.workspace.workspaceFolders!.map(folder => ({ uri: folder.uri.toString(), fsPath: folder.uri.fsPath })));
    assert.notEqual(multiple.cacheFile, expectedCache.cacheFile); assert.equal(builtin.status.cacheFile, multiple.cacheFile);
    assert(multiple.cacheFile!.startsWith(join(root.fsPath, ".c-insight/index")));
    let removed = false;
    const removing = vscode.workspace.onDidChangeWorkspaceFolders(() => { removed = true; });
    try {
      assert(vscode.workspace.updateWorkspaceFolders(1, 1));
      await waitFor(() => removed, "Workspace folder removal event did not arrive");
    } finally { removing.dispose(); }
    await waitFor(() => vscode.workspace.workspaceFolders?.length === 1, "Second workspace folder was not removed");
    assert.equal((await analysis.workspaceSymbols("extra_root_symbol")).length, 0);
    assert.equal(builtin.status.cacheFile, expectedCache.cacheFile);
  } finally { await rm(secondRoot, { recursive: true, force: true }); }
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("TREE_SITTER: real Extension Host, bundled WASM, lazy startup, standalone queries, call-site ranges, project-local snapshots, root changes, cache discovery/watch/search exclusions, dirty buffers, cancellation and external-engine isolation passed.");
}
