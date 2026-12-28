import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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
import { basename as pathBasename, join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import iconv from "iconv-lite";
import { tmpdir } from "node:os";
import { verifySaveOverlap } from "./builtinSaveOverlap";
import { verifyEncoding, verifyUnloadedSymbols } from "./builtinEncoding";
import { verifyLimits } from "./builtinLimits";
import { verifyBatch } from "./builtinBatch";
import { verifyBuiltinEditor, verifyDirtyEditor } from "./builtinEditor";
import { verifyNonblocking } from "./builtinNonblocking";
import { verifyIndexMaintenance } from "./builtinMaintenance";
import { verifyRuntimeEngineConfiguration } from "./builtinConfiguration";
import { verifyPreviewCandidates } from "./previewCandidates";
import { verifyBuiltinPreviewTextMate } from "./builtinPreviewTextMate";
import { verifyPreviewHistory } from "./previewHistory";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 20000;
  while (!condition() && Date.now() < deadline) await pause(50);
  assert(condition(), message);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension); await extension.activate();
  const runtime = await vscode.commands.executeCommand<{ analysis: AnalysisService; builtin: BuiltinService; manager: ClangdManager; views: ViewRegistry; callRepository: CallHierarchyRepository; reliabilityStatusBar: { item: vscode.StatusBarItem } }>("cInsight.test.builtinRuntime"); assert(runtime);
  const { analysis, builtin, manager, views, callRepository } = runtime;
  const status = runtime.reliabilityStatusBar.item;
  const startup: Array<{ phase: string; text: string; tooltip: string; color?: string; command: vscode.StatusBarItem["command"] }> = [];
  const progress = builtin.onDidChangeProgress(({ progress }) => {
    if (progress) startup.push({
      phase: progress.phase, text: status.text, tooltip: (status.tooltip as vscode.MarkdownString).value,
      color: status.backgroundColor?.id, command: status.command,
    });
  });
  assert.equal(analysis.analysisEngine, "builtin"); assert.equal(manager.currentState, "stopped");
  assert.equal(builtin.status.state, "idle", "Activation alone must not scan a project");
  const root = vscode.workspace.workspaceFolders![0].uri;
  const setLevel = (level: string) => vscode.workspace.getConfiguration("cInsight").update("logLevel", level, vscode.ConfigurationTarget.Global);
  await setLevel("debug");
  await verifyBuiltinPreviewTextMate();
  const projectFiles = await vscode.commands.executeCommand<ProjectFilesExplorer>("cInsight.test.projectFilesController"); assert(projectFiles);
  await vscode.commands.executeCommand("cInsight.projectFiles.focus");
  const fileState = () => projectFiles.stateForTest() as { dirty: boolean; scanning: boolean; scans: number; files: Array<{ uri: string }> };
  await waitFor(() => !fileState().dirty && !fileState().scanning, "Initial project file listing did not complete");
  const beforeCacheScans = fileState().scans;
  // Start the outline and project on the smallest worker so later growth crosses a heap tier.
  const budget = () => vscode.workspace.getConfiguration("cInsight.builtin");
  await budget().update("maximumIndexSize", 16, vscode.ConfigurationTarget.Global);
  const main = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "main.c"));
  const editor = await vscode.window.showTextDocument(main);
  const position = new vscode.Position(1, main.lineAt(1).text.indexOf("report"));
  editor.selection = new vscode.Selection(position, position);
  await vscode.commands.executeCommand("cInsight.refresh");
  assert((await analysis.documentSymbols(main.uri)).some(symbol => symbol.name === "main"));
  assert.equal(startup.length, 0, "Local outlines must not start project progress");
  assert.equal(builtin.status.needsConsent, true);
  await budget().update("maximumIndexSize", 128, vscode.ConfigurationTarget.Global);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(builtin.status.fullScans, 0, "Setting a budget must not grant consent");
  await budget().update("maximumIndexSize", 16, vscode.ConfigurationTarget.Global);
  assert(!await vscode.commands.executeCommand("vscode.provideDocumentSemanticTokens", main.uri));
  assert.deepEqual(await vscode.commands.executeCommand("vscode.executeDefinitionProvider", main.uri, position), []);
  const unbuilt = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", main.uri, position.translate(0, 2));
  assert(!unbuilt.items.some(item => item.label === "report" && item.detail?.includes("api.")));
  assert.equal(status.text, "C Insight: No index built");
  assert.equal(status.backgroundColor?.id, "statusBarItem.warningBackground");
  assert.equal(status.command, "cInsight.setup");
  assert.equal(builtin.status.fullScans, 0);
  assert(!existsSync(join(root.fsPath, ".c-insight")));
  assert.equal(await vscode.commands.executeCommand("cInsight.builtin.updateIndex"), true);
  const definitions = await analysis.definition(main.uri, position);
  await verifyBuiltinEditor(main, position);
  assert.equal(definitions.length, 1); assert.equal(definitions[0].uri.toString(), vscode.Uri.joinPath(root, "api.c").toString());
  await verifyPreviewHistory(main, 0, position, "report");
  const expectedCache = builtinCacheLocation([{ uri: root.toString(), fsPath: root.fsPath }]);
  await builtin.flush();
  progress.dispose();
  // Loading is only needed on cold startup. The outline already initialized the parser.
  for (const phase of ["scanning", "files", "organizing"]) assert(startup.some(event => event.phase === phase), phase);
  const checking = startup.find(event => event.phase === "files")!;
  assert.match(checking.text, /^\$\(sync~spin\) C Insight: Indexing \d+%$/);
  assert.match(checking.tooltip, /Building index \d+% · \d+:\d\d/);
  for (const event of startup) {
    assert.equal(event.color, "statusBarItem.warningBackground");
    assert.equal(event.command, "cInsight.openProjectDiagnostics");
    assert.match(event.tooltip, /Click to open Project Diagnostics/);
    assert(event.text.startsWith("$(sync~spin) C Insight: Indexing "));
    assert.doesNotMatch(event.text, /\d+:\d\d/);
  }
  assert.match(checking.tooltip, /Files processed: 0 \/ \d+/);
  assert.match(checking.tooltip, /Waiting for a queryable index/);
  const assertLastBuild = (operation: "build" | "rebuild") => {
    const record = builtin.status.timings?.build;
    assert(record); assert.equal(record.operation, operation);
    const date = new Date(record.completedAt);
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace("T", " ");
    const tooltip = (status.tooltip as vscode.MarkdownString).value;
    assert(tooltip.startsWith(`Built-in Index · Last index ${operation}: ${local} (duration: `), tooltip);
    assert.match(tooltip, /C Insight analysis is ready\./);
    assert.match(tooltip, /Notes:.*Macro expansion/s);
    assert.equal(status.text, "$(check) C Insight");
    assert.equal(status.backgroundColor, undefined);
  };
  assertLastBuild("build");
  assert.equal(builtin.status.cacheFile, expectedCache.cacheFile); assert.equal(builtin.status.cacheMode, "project");
  assert.match(pathBasename(expectedCache.cacheFile!), /^builtin-[a-f0-9]{64}\.json\.gz$/);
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
  await verifyDirtyEditor(main);
  assert.equal((await callRepository.incoming(roots[0]))[0].fromRanges.length, 3, "Explicit queries must invalidate cached call relationships after a dirty-buffer edit");
  assert.equal((await analysis.workspaceSymbols("hidden_from_index")).length, 0);
  await assert.rejects(analysis.prepareTypeHierarchy(main.uri, position), /Built-in Index/);
  await vscode.commands.executeCommand("cInsight.preview.focus");
  await views.preview.showLocation(definitions[0], "definition", "report");
  assert.equal(views.preview.sessionState()?.uri, definitions[0].uri.toString());
  const preview = views.preview as unknown as { view?: vscode.WebviewView };
  const previewDeadline = Date.now() + 15000;
  while (!preview.view?.webview.html.includes("report") && Date.now() < previewDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert(preview.view?.webview.html.includes("report"), "Real Code Preview must render the source");
  const sourceHtml = preview.view?.webview.html ?? "";
  assert(/class="sem sem-function [^"]*">report<\/span>/.test(sourceHtml), "Preview should color the report definition");
  assert.equal(sourceHtml.match(/class="sem sem-parameter [^"]*">value<\/span>/g)?.length, 2);
  await verifyPreviewCandidates(views, analysis, root);
  const macro = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "macros.c"));
  const macroRoots = await callRepository.prepare(macro.uri, new vscode.Position(1, 9), undefined, { macroCallers: true });
  const macroCalls = await callRepository.incomingResult(macroRoots[0]);
  assert.equal(macroCalls.macroScope?.name, "ALIAS");
  assert.equal(macroCalls.calls.length, 1); assert.equal(macroCalls.calls[0].from.name, "indirect");
  assert.equal(macroCalls.calls[0].fromRanges[0].start.line, 3);
  const shadow = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "macro-shadow.c"));
  const macroPosition = new vscode.Position(1, shadow.lineAt(1).text.indexOf("TRACE"));
  const secondCall = new vscode.Position(3, shadow.lineAt(3).text.indexOf("TRACE(2)"));
  const variableUse = new vscode.Position(3, shadow.lineAt(3).text.indexOf("TRACE++"));
  const variableDefinition = new vscode.Position(3, shadow.lineAt(3).text.indexOf("TRACE"));
  const shadowDefinitions = await analysis.definition(shadow.uri, secondCall);
  assert.equal(shadowDefinitions.length, 1); assert(shadowDefinitions[0].range.start.isEqual(macroPosition));
  assert.match((await analysis.hover(shadow.uri, secondCall))!, /#define TRACE\(x\)/);
  const shadowReferences = await analysis.references(shadow.uri, macroPosition, false);
  assert.deepEqual(shadowReferences.map(reference => reference.range.start.line), [2, 3]);
  const shadowRoots = await callRepository.prepare(shadow.uri, secondCall, undefined, { macroCallers: true });
  const shadowCallers = await callRepository.incomingResult(shadowRoots[0]);
  assert.equal(shadowCallers.macroScope?.name, "TRACE");
  assert.deepEqual(shadowCallers.calls.map(call => call.from.name).sort(), ["first", "second"]);
  const rootAtDefinition = await callRepository.prepare(shadow.uri, macroPosition, undefined, { macroCallers: true });
  assert.equal((await callRepository.incomingResult(rootAtDefinition[0])).calls.length, 2);
  const secondRoot = await analysis.prepareCallHierarchy(shadow.uri, new vscode.Position(3, shadow.lineAt(3).text.indexOf("second")));
  assert.deepEqual((await analysis.outgoingCalls(secondRoot[0])).map(call => [call.to.name, call.to.kind]), [["TRACE", 14]]);
  assert((await analysis.definition(shadow.uri, variableUse))[0].range.start.isEqual(variableDefinition));
  assert.equal((await analysis.references(shadow.uri, variableDefinition, false)).length, 1);
  await views.preview.showLocation(shadowDefinitions[0], "definition", "TRACE");
  assert.equal(views.preview.sessionState()?.uri, shadow.uri.toString());
  console.log("BUILTIN_INDEX_MACRO_SHADOW: macro definitions, hover, preview target, references, repository callers and outgoing calls retain macro identity; bare variables stay lexical.");
  await verifyEncoding(builtin, analysis, root, status, views);
  await verifyLimits(builtin, views, root, status);
  await verifyBatch(builtin, views, root, status);
  await verifyNonblocking(builtin, analysis, views, root, status);
  await verifyIndexMaintenance(builtin, analysis, views);
  assertLastBuild("rebuild");
  await verifyRuntimeEngineConfiguration(analysis, manager, views);
  await vscode.commands.executeCommand("cInsight.goToDefinition");
  const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, "api.c"));
  const edit = new vscode.WorkspaceEdit(); edit.replace(document.uri, new vscode.Range(0, 0, 0, document.lineAt(0).text.length), "int report(int value) { return value + 1; }");
  await vscode.workspace.applyEdit(edit);
  assert.equal((await analysis.definition(main.uri, position)).length, 1);
  const fullScans = builtin.status.fullScans;
  const generationBeforeLogging = builtin.status.generation;
  await setLevel("off");
  await setLevel("debug");
  await builtin.whenIdle();
  assert.equal(builtin.status.fullScans, fullScans);
  assert.equal(builtin.status.generation, generationBeforeLogging);
  assert.equal(manager.currentState, "stopped");
  await document.save();
  assert.equal((await analysis.definition(main.uri, position)).length, 1);
  await builtin.whenIdle();
  assert.equal(builtin.status.fullScans, fullScans, "Saving one source must not rediscover the workspace");
  assert.equal(builtin.status.updateMode, "incremental"); assert.equal(builtin.status.checked, 1);
  await verifySaveOverlap(builtin, analysis, root, document);
  for (const name of ["saved[1].c", "saved{1}.c"]) {
    const added = vscode.Uri.joinPath(root, name), moved = vscode.Uri.joinPath(root, `renamed-${name}`);
    await vscode.workspace.fs.writeFile(added, Buffer.from("int incremental_created;\n"));
    let locations: Awaited<ReturnType<AnalysisService["workspaceSymbols"]>> = [];
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      locations = await analysis.workspaceSymbols("incremental_created"); if (locations.length) break; await pause(50);
    }
    assert.equal(locations.length, 1, `Incremental discovery did not retain literal filename ${name}`);
    await vscode.workspace.fs.rename(added, moved);
    while (Date.now() < deadline) {
      locations = await analysis.workspaceSymbols("incremental_created");
      if (locations.length === 1 && locations[0].location.uri === moved.toString()) break;
      await pause(50);
    }
    assert.equal(locations[0].location.uri, moved.toString());
    await vscode.workspace.fs.delete(moved);
    while (Date.now() < deadline) { locations = await analysis.workspaceSymbols("incremental_created"); if (!locations.length) break; await pause(50); }
    assert.equal(locations.length, 0);
  }
  assert.equal(builtin.status.fullScans, fullScans, "Source create/delete/rename must remain incremental");
  await analysis.refreshSourceIndex(); await analysis.workspaceSymbols("report");
  assert.equal(builtin.status.fullScans, fullScans! + 1, "Explicit reconciliation must retain full scan capability");
  console.log("BUILTIN_INDEX_INCREMENTAL: save, literal filenames, create/delete/rename, cross-file queries and explicit full reconciliation passed.");
  const cancellation = new vscode.CancellationTokenSource(); cancellation.cancel();
  await assert.rejects(analysis.definition(main.uri, position, cancellation.token), /cancel/i); cancellation.dispose();
  assert.equal(manager.currentState, "stopped"); assert.equal(manager.languageClient, undefined, "No managed clangd may be created");
  assert.equal(vscode.extensions.getExtension("ms-vscode.cpptools")?.isActive ?? false, false);
  assert(analysis.requestTimingStats().byMethod["builtin/textDocument/definition"]);
  await builtin.flush(); assert(builtin.status.files >= 3); assert(builtin.status.cacheSaved);
  const api = vscode.window as any;
  const { showErrorMessage, showQuickPick, showWarningMessage } = api;
  const oldWorker = (builtin as any).worker;
  const beforeRecovery = builtin.status;
  const notices: string[] = [];
  try {
    // Exercise the notification, status bar and QuickPick without exhausting the host.
    api.showWarningMessage = async (message: string) => { notices.push(message); };
    const protection = { kind: "token", operation: "textDocument/semanticTokens", uri: main.uri.toString(), skipped: 2 };
    for (let i = 0; i < 2; i++) oldWorker.emit("message", { protection, stats: { ...beforeRecovery, protection } });
    await waitFor(() => status.text.includes("$(warning)"), "Protection did not reach the status bar");
    assert.equal(notices.filter(n => n.includes("Simplified semantic coloring")).length, 1);
    api.showQuickPick = async (rows: vscode.QuickPickItem[]) => rows.find(row => row.label.includes("Dismiss Index Protection"));
    await vscode.commands.executeCommand("cInsight.setup");
    assert.equal(builtin.status.protection, undefined);
    assert.equal(builtin.status.generation, beforeRecovery.generation);
    assert(builtin.status.available);
    api.showErrorMessage = async (message: string) => { notices.push(message); };
    await oldWorker.terminate();
    await waitFor(() => !!builtin.status.workerFailed && status.text.includes("$(error)"), "Worker failure was not visible");
    assert.equal(builtin.status.available, false);
    await assert.rejects(builtin.whenIdle());
    assert.equal((builtin as any).worker, undefined);
    assert.equal(builtin.status.fullScans, beforeRecovery.fullScans);
    assert.equal(notices.filter(n => n.includes("worker stopped")).length, 1);
    api.showQuickPick = async (rows: vscode.QuickPickItem[]) => {
      const first = rows.find(row => row.kind !== vscode.QuickPickItemKind.Separator);
      assert.match(first!.label, /Restart Built-in Index Worker/);
      return first;
    };
    // CI-REG-073: simulate the protected reply without exhausting the Extension Host.
    const service = builtin as any;
    const send = service.send;
    let probes = 0;
    try {
      service.send = async (method: string, params: unknown) => {
        if (method !== "checkCache") return send.call(service, method, params);
        probes++;
        const guard = { kind: "heap", operation: "checkCache" };
        service.worker.emit("message", { protection: guard, stats: { ...service.stats, protection: guard } });
        throw Object.assign(new Error("heap headroom"), { name: "IndexProtection" });
      };
      await vscode.commands.executeCommand("cInsight.setup");
      assert(!builtin.status.available && !builtin.status.workerFailed && !builtin.status.needsConsent);
      assert.equal(analysis.sourceIndexStatus?.protection?.operation, "checkCache");
      await assert.rejects(builtin.request("workspace/symbol", { query: "report" }), /cancel/i);
      assert.equal(probes, 1);
    } finally { service.send = send; }
    const protectedWorker = service.worker;
    api.showQuickPick = async (rows: vscode.QuickPickItem[]) => rows.find(row => row.label.includes("Check Built-in Index"));
    await vscode.commands.executeCommand("cInsight.setup");
    assert.equal(service.worker, protectedWorker);
    assert.equal(builtin.status.protection, undefined);
    assert(builtin.status.available && builtin.status.cacheLoaded);
    assert(builtin.status.generation! > beforeRecovery.generation!);
    assert.notEqual((builtin as any).worker, oldWorker);
    assert((await analysis.workspaceSymbols("report")).length);
    console.log("BUILTIN_RECOVERY: manually restored saved index and queries after worker exit.");
  } finally { Object.assign(api, { showQuickPick, showErrorMessage, showWarningMessage }); }
  const secondRootDirectory = await mkdtemp(join(tmpdir(), "c-insight-second-root-"));
  try {
    await mkdir(join(secondRootDirectory, ".vscode"));
    await writeFile(join(secondRootDirectory, ".vscode/settings.json"), JSON.stringify({ "files.encoding": "gbk" }));
    await writeFile(join(secondRootDirectory, "extra.c"), iconv.encode("/* 中文注释：第二个目录的独立编码。 */\nint extra_root_symbol;\n", "gbk"));
    let added = false;
    const adding = vscode.workspace.onDidChangeWorkspaceFolders(() => { added = true; });
    try {
      assert(vscode.workspace.updateWorkspaceFolders(1, 0, { uri: vscode.Uri.file(secondRootDirectory) }));
      await waitFor(() => added, "Workspace folder addition event did not arrive");
    } finally { adding.dispose(); }
    await waitFor(() => vscode.workspace.workspaceFolders?.length === 2, "Second workspace folder was not added");
    assert(builtin.status.needsConsent);
    const beforeOutline = builtin.status.fullScans;
    assert((await analysis.documentSymbols(main.uri)).length);
    assert.equal(builtin.status.fullScans, beforeOutline);
    await assert.rejects(analysis.workspaceSymbols("extra_root_symbol"), /cancel/i);
    assert.equal(await vscode.commands.executeCommand("cInsight.builtin.updateIndex"), true);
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
    assert(!builtin.status.needsConsent);
    assert.equal((await analysis.workspaceSymbols("extra_root_symbol")).length, 0);
    assert.equal(builtin.status.cacheFile, expectedCache.cacheFile);
  } finally { await rm(secondRootDirectory, { recursive: true, force: true }); }
  await verifyUnloadedSymbols(builtin, analysis, root, views);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  console.log("BUILTIN_INDEX: real Extension Host, bundled WASM, lazy startup, standalone queries, call-site ranges, project-local snapshots, root changes, cache discovery/watch/search exclusions, dirty buffers, cancellation and external-engine isolation passed.");
}
