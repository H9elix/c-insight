import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ClangdManager } from "../../../src/clangd/clangdManager";

async function until(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert(predicate(), message);
}

// Intercept only the UI choices. The commands, path checks, workspace writes,
// failed activation and recovery run in a real, isolated extension host.
export async function run(): Promise<void> {
  const api = vscode.window as unknown as Record<string, (...args: any[]) => any>;
  const { showQuickPick, showInformationMessage, showErrorMessage, createInputBox, showOpenDialog } = api;
  const extension = vscode.extensions.getExtension("H9elix.c-insight");
  assert(extension);
  const errors: string[] = [];
  const receipts: string[] = [];
  api.showInformationMessage = async (message: string) => { receipts.push(message); };
  let labels: string[] = [], choose = "", input = "", browse = false, validation = "";
  api.showErrorMessage = async (message: string) => { errors.push(message); };
  api.showQuickPick = async (rows: vscode.QuickPickItem[]) => {
    if (rows[0].label === "This Workspace Only") {
      assert.match(rows[0].description!, /settings\.json|\.code-workspace/);
      assert.match(rows[0].detail!, /Restarts managed clangd/);
      assert.equal(rows[1].label, "Set as User Default");
      return rows[0];
    }
    labels = rows.map(r => r.label.replace(/^\$\([^)]+\) /, ""));
    assert.deepEqual(labels.slice(-4), ["Common Actions", "Switch Analysis Engine…", "Open Project Diagnostics", "Getting Started"]);
    assert.equal(new Set(labels).size, labels.length);
    const row = labels.indexOf(choose);
    if (choose) assert.notEqual(row, -1, choose + ": " + labels.join(", "));
    return rows[row];
  };
  api.showOpenDialog = async () => [vscode.Uri.file(input)];
  api.createInputBox = () => {
    let hide: () => void, accept: () => void, pick: () => void;
    let picked = false;
    return {
      value: "", onDidChangeValue: () => {},
      onDidHide(fn: () => void) { hide = fn; }, onDidAccept(fn: () => void) { accept = fn; },
      onDidTriggerButton(fn: () => void) { pick = fn; },
      set validationMessage(value: string) { if (value) { validation = value; queueMicrotask(hide); } },
      show() {
        if (browse) { browse = false; picked = true; queueMicrotask(pick); return; }
        if (!input) { queueMicrotask(hide); return; }
        if (!picked) this.value = input;
        queueMicrotask(accept);
      },
      dispose() {},
    };
  };
  try {
    await extension.activate();
    const { analysis, manager, reliabilityStatusBar: { item } } = await vscode.commands.executeCommand<{
      analysis: AnalysisService; manager: ClangdManager; reliabilityStatusBar: { item: vscode.StatusBarItem };
    }>("cInsight.test.builtinRuntime");
    const root = vscode.workspace.workspaceFolders![0].uri;
    const settings = () => vscode.workspace.getConfiguration("cInsight");
    const click = async (selection = "") => {
      choose = selection;
      assert.equal(item.command, "cInsight.setup");
      await vscode.commands.executeCommand("cInsight.setup");
      const discovery = await vscode.commands.executeCommand<{ visible: string[]; noticeAttempted: boolean }>("cInsight.test.viewDiscoveryState");
      assert.deepEqual(discovery.visible, []);
      assert(!discovery.noticeAttempted);
    };
    assert.equal(errors.length, 1);
    assert.equal(manager.currentState, "failed");
    assert.equal(item.backgroundColor?.id, "statusBarItem.errorBackground");
    await click();
    if (analysis.analysisEngine === "microsoft") {
      assert.match(errors[0], /Microsoft C\/C\+\+ is not installed in this extension host/);
      assert.doesNotMatch(errors[0], /MicrosoftProviderConfigurationError/);
      assert.match((item.tooltip as vscode.MarkdownString).value, /Microsoft C\/C\+\+ is not installed/);
      assert(labels.includes("Open Microsoft C/C++ Extension"));
      assert(!labels.some(s => /clangd|compile_commands/.test(s)));
      console.log("STATUS ACTIONS: missing Microsoft extension passed");
      return;
    }
    assert.equal(manager.failureReason, "location");
    assert.match(errors[0], /Cannot run clangd at .*missing-clangd/);
    assert.match((item.tooltip as vscode.MarkdownString).value, /No usable clangd executable/);
    assert(labels.includes("No usable clangd executable found"));
    assert(labels.indexOf("No compile_commands.json found.") > labels.indexOf("No usable clangd executable found"));
    const startPath = "Set clangd Executable Path…";
    await click(startPath);
    input = path.join(root.fsPath, "second-missing-clangd");
    await click(startPath);
    assert.match(validation, /File or directory not found: .*second-missing-clangd \(ENOENT\)/);
    assert.equal(settings().get("clangd.path"), path.join(root.fsPath, "missing-clangd"));
    const editor = await vscode.window.showTextDocument(vscode.Uri.joinPath(root, "main.c"));
    let starts = 0;
    const started = manager.onDidStart(() => starts++);
    input = process.env.CINSIGHT_TEST_CLANGD20 || "/usr/bin/clangd-20";
    await click(startPath);
    await until(() => starts === 1 && item.backgroundColor?.id === "statusBarItem.warningBackground", "Did not recover to missing database");
    assert.equal(settings().inspect("clangd.path")?.workspaceValue, input);
    assert.equal(settings().inspect("clangd.path")?.globalValue, undefined);
    assert(receipts.some(s => s.includes('"cInsight.clangd.path"') && s.includes(input)));
    assert((await analysis.documentSymbols(editor.document.uri)).some(s => s.name === "main"));
    await click();
    assert(!labels.includes("No usable clangd executable found"));
    assert(labels.includes("Search Again for compile_commands.json"));
    const directory = path.join(root.fsPath, "..", "build folder");
    const file = path.join(directory, "compile_commands.json");
    await mkdir(directory);
    await writeFile(file, "{}");
    const databasePath = "Set compile_commands.json Path…";
    input = directory;
    await click(databasePath);
    assert.match(validation, /array of compile commands/);
    await writeFile(file, "{");
    await click(databasePath);
    assert.match(validation, /Invalid JSON in compile_commands.json/);
    assert.equal(settings().inspect("compileCommandsDir")?.workspaceValue, undefined);
    const entry = { directory: root.fsPath, file: "main.c", arguments: ["cc", "-c", "main.c"] };
    await writeFile(file, JSON.stringify([entry]));
    browse = true;
    input = file;
    await click(databasePath);
    await until(() => starts === 2 && item.text === "$(check) C Insight", "Valid compilation database did not clear warning");
    assert.equal(settings().inspect("compileCommandsDir")?.workspaceValue, directory);
    assert.equal(settings().inspect("compileCommandsDir")?.globalValue, undefined);
    assert(receipts.some(s => s.includes('"cInsight.compileCommandsDir"') && s.includes(directory)));
    assert.equal(item.command, "cInsight.openProjectDiagnostics");
    // Feed a controlled progress event to the running client; the tiny fixture
    // cannot reliably keep clangd indexing while we check the status item.
    manager["handleIndexProgress"]({ kind: "begin", title: "indexing", percentage: 42 });
    assert.match(item.text, /Indexing 42%/);
    assert.equal(item.backgroundColor?.id, "statusBarItem.warningBackground");
    assert.equal(item.command, "cInsight.openProjectDiagnostics");
    assert.match((item.tooltip as vscode.MarkdownString).value, /Click to open Project Diagnostics/);
    manager["handleIndexProgress"]({ kind: "end" });
    await until(() => item.text === "$(check) C Insight", "Index progress remained after completion");
    assert.equal(item.backgroundColor, undefined);
    await writeFile(file, "[]");
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    manager["handleIndexProgress"]({ kind: "begin", title: "indexing", percentage: 15 });
    assert.match(item.text, /Indexing 15%/);
    assert.match((item.tooltip as vscode.MarkdownString).value, /Click to see how to resolve these issues/);
    await click();
    manager["handleIndexProgress"]({ kind: "end" });
    await until(() => item.text.includes("1 issue"), "The warning should outlast indexing");
    assert(labels.includes("No compile command for this source file"));
    assert(labels.includes("Open compile_commands.json"));
    assert.equal(starts, 2);
    await writeFile(file, "{");
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    await click();
    assert(labels.includes("Cannot read compile_commands.json"));
    await writeFile(file, JSON.stringify([entry]));
    input = directory;
    await click(databasePath);
    await until(() => starts === 3 && item.text === "$(check) C Insight", "Same-path repair did not take effect");
    assert.equal(errors.length, 1);
    started.dispose();
    console.log("STATUS ACTIONS: clangd recovery, path validation and warning menu passed");
  } finally {
    Object.assign(api, { showQuickPick, showInformationMessage, showErrorMessage, createInputBox, showOpenDialog });
  }
}
