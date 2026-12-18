import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { TreeNode } from "../../../src/views/treeNode";

export async function verifyLimits(builtin: BuiltinService, views: ViewRegistry, root: vscode.Uri): Promise<void> {
  const config = () => vscode.workspace.getConfiguration("cInsight.builtin");
  const api = vscode.window as any;
  const { showWarningMessage, showInputBox, showQuickPick, showErrorMessage } = api;
  let pick = "", confirm = false;
  const errors: string[] = [];
  api.showQuickPick = async (rows: vscode.QuickPickItem[], options: vscode.QuickPickOptions) => {
    const option = rows.find(row => row.label.includes(pick));
    assert(option, "No file option: " + pick);
    return options?.canPickMany ? [option] : option;
  };
  api.showInputBox = async (options: vscode.InputBoxOptions) => {
    assert(options.validateInput!("0")); assert(options.validateInput!("1048576"));
    assert(!options.validateInput!(options.value!));
    return options.value;
  };
  api.showWarningMessage = async (_message: string, options: any, ...items: string[]) => {
    assert(options.modal); return confirm ? items[0] : undefined;
  };
  api.showErrorMessage = (message: string) => { errors.push(message); return Promise.resolve(); };
  const roots = () => views.status.getRoots().flatMap(node => node.children ?? []);
  const act = async (node?: TreeNode) => {
    assert(node?.command);
    await vscode.commands.executeCommand(node.command.command, ...node.command.arguments!);
    assert.deepEqual(errors, []);
  };
  const file = async (name: string) => {
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    const group = roots().find(node => node.id === "builtin-skips")?.children?.find(node => node.id === "builtin-skips:size");
    assert(group);
    return (await views.status.getChildren(group)).find(node => node.label === name);
  };
  const large = vscode.Uri.joinPath(root, "large.c");
  const batch = Array.from({ length: 10 }, (_, i) => vscode.Uri.joinPath(root, "budget" + i + ".c"));
  const MiB = 1024 * 1024;
  const original = ["maximumIndexSize", "maximumFileSize"].map(key => config().inspect(key));
  const set = async (name: string, value: unknown) => {
    const changed = new Promise<void>(resolve => {
      const observer = vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration("cInsight.builtin." + name)) { observer.dispose(); resolve(); }
      });
    });
    await config().update(name, value, vscode.ConfigurationTarget.Workspace);
    await changed;
  };
  try {
    await vscode.workspace.fs.writeFile(large, Buffer.from("/*" + "x".repeat(2 * MiB) + "*/\nint big_file_marker;"));
    await builtin.refresh();
    assert.equal(builtin.status.skipReasons?.size, 1);
    pick = "Allow This File";
    await act(await file("large.c"));
    assert.equal(builtin.fileLimits.size, 0);
    confirm = true;
    await act(await file("large.c"));
    assert.equal(builtin.fileLimits.get(large.toString()), 3 * MiB);
    assert.equal(builtin.status.skipReasons?.size, undefined);
    assert.equal(config().get("maximumFileSize"), 2);
    pick = "large.c";
    await act(roots().find(node => node.label.startsWith("Manage File Size")));
    assert.equal(builtin.fileLimits.size, 0);
    assert.equal(builtin.status.skipReasons?.size, 1);
    pick = "Increase Workspace File";
    await act(await file("large.c"));
    assert.equal(config().inspect("maximumFileSize")?.workspaceValue, 3);
    assert.equal(config().inspect("maximumFileSize")?.globalValue, original[1]?.globalValue);
    assert.equal(builtin.status.skipReasons?.size, undefined);
    // Long identifiers make large packed models without a large symbol count.
    await set("maximumIndexSize", 16);
    for (const [n, uri] of batch.entries()) {
      const contents = Array.from({ length: 1000 }, (_, i) => `int marker_${n}_${i}_${"x".repeat(950)};`).join("\n");
      await vscode.workspace.fs.writeFile(uri, Buffer.from(contents));
    }
    await builtin.refresh();
    assert(builtin.status.budgetSkippedBytes! > 0);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    await act(roots().find(node => node.label.startsWith("Increase Index Budget")));
    assert.equal(config().inspect("maximumIndexSize")?.globalValue, original[0]?.globalValue);
    assert(Number(config().inspect("maximumIndexSize")?.workspaceValue) > 16);
    assert.equal(builtin.status.budgetSkippedBytes, 0);
    console.log("BUILTIN_INDEX_LIMITS: cancel, scoped exception, revoke, confirmed workspace file and model increases and automatic reconciliation passed.");
  } finally {
    Object.assign(api, { showWarningMessage, showInputBox, showQuickPick, showErrorMessage });
    await Promise.all([large, ...batch].map(uri => vscode.workspace.fs.delete(uri).then(undefined, () => undefined)));
    for (const key of ["maximumIndexSize", "maximumFileSize"]) await config().update(key, undefined, vscode.ConfigurationTarget.Workspace);
    builtin.invalidate();
    await builtin.whenIdle();
  }
}
