import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import { MiB } from "../../../src/builtin/resourceLimits";
import type { ViewRegistry } from "../../../src/views/viewRegistry";

export async function verifyBatch(builtin: BuiltinService, views: ViewRegistry, root: vscode.Uri, status: vscode.StatusBarItem): Promise<void> {
  const folder = vscode.Uri.joinPath(root, "batch");
  const file = (name: string) => vscode.Uri.joinPath(folder, name);
  const api = vscode.window as any;
  const { showQuickPick, showWarningMessage, showInformationMessage, showErrorMessage } = api;
  const errors: string[] = [], summaries: string[] = [];
  let action = "", confirm = false, confirmations = 0;
  let choose: (items: vscode.QuickPickItem[]) => unknown;
  api.showQuickPick = async (items: vscode.QuickPickItem[], options: vscode.QuickPickOptions) => {
    if (!options.canPickMany) {
      if (action === "encoding" && items.some(row => row.label === "GBK")) return items.find(row => row.label === "GBK");
      if (action === "encodings") return items.find(row => row.label === "Restore Automatic Detection");
      const option = items.find(item => (item as { op?: string }).op === action);
      assert(option, "Missing action: " + action);
      return option;
    }
    assert(options.matchOnDescription);
    return choose(items);
  };
  api.showWarningMessage = async (_message: string, options: vscode.MessageOptions, ...items: string[]) => {
    assert(options.modal); confirmations++; return confirm ? items[0] : undefined;
  };
  api.showErrorMessage = async (message: string) => { errors.push(message); };
  api.showInformationMessage = async (message: string) => { summaries.push(message); };
  const act = async (op: string, selection: typeof choose, entry = "batch") => {
    action = op; choose = selection;
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    const command = views.status.getRoots().flatMap(node => node.children ?? [])
      .find(node => node.command?.arguments?.[0] === entry)?.command;
    assert(command, entry);
    await vscode.commands.executeCommand(command.command, ...command.arguments!);
    assert.deepEqual(errors, []);
  };
  const color = () => status.backgroundColor?.id;
  try {
    for (const dir of ["alpha", "beta"]) await vscode.workspace.fs.createDirectory(file(dir));
    const names = ["alpha/same.h", "beta/same.h", ...Array.from({ length: 99 }, (_, i) => "bad" + i + ".h")];
    await Promise.all(names.map((name, i) => vscode.workspace.fs.writeFile(file(name),
      i === 2 ? Buffer.from([0x41, 0xff, 0x0a]) : Buffer.from([0x2f, 0x2f, 0xd6, 0xd0, 0xce, 0xc4, 0x0a]))));
    await vscode.workspace.fs.writeFile(file("binary.h"), Buffer.from([0x41, 0x42, 0, 0, 0xff, 0x13, 0x61]));
    for (const n of [2, 3]) await vscode.workspace.fs.writeFile(file(n + ".c"), Buffer.from("/*" + "x".repeat(n * MiB) + "*/\n"));
    await builtin.refresh();
    assert.equal(builtin.status.skipReasons?.encoding, 101);
    assert.equal(builtin.status.skipReasons?.binary, 1);
    assert.equal(builtin.status.skipReasons?.size, 2);
    const scans = builtin.status.fullScans!;
    const { withProgress } = api;
    const cancel = new vscode.CancellationTokenSource();
    const skipPage = builtin.skipPage;
    let pages = 0;
    try {
      api.withProgress = (options: vscode.ProgressOptions, run: (reporter: unknown, token: vscode.CancellationToken) => unknown) => {
        assert(options.cancellable);
        return run({}, cancel.token);
      };
      builtin.skipPage = async page => { pages++; cancel.cancel(); return skipPage.call(builtin, page); };
      await act("ignore", () => assert.fail("A cancelled list must never open the picker"));
      assert.equal(pages, 1);
    } finally {
      cancel.dispose();
      builtin.skipPage = skipPage;
      api.withProgress = withProgress;
    }
    await act("ignore", items => {
      assert.equal(items.length, 103);
      assert(!items.some(item => item.label.endsWith("binary.h")));
      return undefined;
    });
    assert.equal(builtin.ignored.length, 0);
    await act("ignore", items => items);
    assert.equal(builtin.ignored.length, 103);
    assert.equal(color(), undefined);
    await act("ignored", items => items.filter(item => item.label.endsWith("same.h")), "ignored");
    assert.equal(builtin.ignored.length, 101);
    assert.equal(color(), "statusBarItem.warningBackground");
    await act("ignore", async items => {
      assert.equal(items.length, 2);
      assert.notEqual(items[0].label, items[1].label);
      await builtin.setIgnored({ uri: file("alpha/same.h").toString(), reason: "encoding" }, true);
      return items;
    });
    assert.match(summaries.at(-1)!, /1 processed, 1 no longer applicable/);
    assert.equal(builtin.ignored.length, 103);
    assert.equal(builtin.status.fullScans, scans);

    // A separate VS Code profile still shares the desktop clipboard. Only write on an isolated display.
    const isolated = process.env.C_INSIGHT_TEST_CLIPBOARD === "1";
    await act("copy", items => {
      const matching = items.filter(item => item.label.endsWith("same.h"));
      assert.equal(matching.length, 2);
      return isolated ? matching : undefined;
    });
    if (isolated) {
      const copied = await vscode.env.clipboard.readText();
      assert.deepEqual(copied.split(/\r?\n/).sort(), ["alpha", "beta"].map(dir => file(dir + "/same.h").fsPath));
      console.log("BUILTIN_INDEX_BATCH_CLIPBOARD: copied both absolute paths to the isolated clipboard.");
    }
    await act("retry", items => { assert.equal(items.length, 104); return items; });
    assert.equal(builtin.status.updateMode, "incremental");
    assert.equal(builtin.status.fullScans, scans);
    assert.match(summaries.at(-1)!, /104 still skipped/);
    const start = performance.now();
    await act("encoding", items => { assert.equal(items.length, 101); return items; });
    assert.equal(builtin.fileEncodings.size, 101);
    assert.equal(builtin.status.manualEncodingFiles, 100);
    assert.match(summaries.at(-1)!, /100 indexed, 1 still skipped/);
    assert.equal(builtin.status.updateMode, "incremental");
    assert.equal(builtin.status.fullScans, scans);
    assert.equal(color(), undefined, "An ignored encoding warning remains ignored after decoding fails");
    console.log("CI-REG-064: 101 files across pages, 100 decoded and 1 rejected in " + Math.round(performance.now() - start) + " ms");
    await act("encodings", items => { assert.equal(items.length, 101); return items; }, "encodings");
    assert.equal(builtin.fileEncodings.size, 0);
    assert.equal(builtin.status.skipReasons?.encoding, 101);
    assert.equal(builtin.status.fullScans, scans);
    await act("allow", items => { assert.equal(items.length, 2); return items; });
    assert.equal(builtin.fileLimits.size, 0);
    assert.equal(builtin.status.fullScans, scans);
    confirm = true;
    await act("allow", items => items);
    assert.equal(confirmations, 2);
    assert.equal(builtin.status.fullScans, scans + 1);
    for (const n of [2, 3]) assert.equal(builtin.fileLimits.get(file(n + ".c").toString()), (n + 1) * MiB);
    assert.match(summaries.at(-1)!, /2 indexed, 0 still skipped/);
    await act("ignored", items => { assert.equal(items.length, 103); return items; });
    assert.equal(builtin.ignored.length, 0, "Restoring should also clear rules for files no longer skipped");
    await act("limits", items => items, "limits");
    assert.equal(confirmations, 3);
    assert.equal(builtin.fileLimits.size, 0);
    assert.equal(builtin.status.fullScans, scans + 2);
    assert.match(summaries.at(-1)!, /0 indexed, 2 still skipped/);
    console.log("BUILTIN_INDEX_BATCH: cross-page selection, duplicate names, cancellation, stale selection, warnings, retry and size exceptions passed.");
  } finally {
    Object.assign(api, { showQuickPick, showWarningMessage, showInformationMessage, showErrorMessage });
    await vscode.workspace.fs.delete(folder, { recursive: true });
    builtin.invalidate();
    await builtin.whenIdle();
  }
}
