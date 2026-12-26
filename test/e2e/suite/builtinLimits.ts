import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { TreeNode } from "../../../src/views/treeNode";

async function acceptQuickInput<T>(input: Thenable<T>): Promise<T> {
  let settled = false;
  const result = Promise.resolve(input).finally(() => { settled = true; });
  const until = Date.now() + 5000;
  while (!settled && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!settled) await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  }
  if (!settled) {
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    assert.fail("Native Quick Input did not accept the selected option");
  }
  return result;
}

export async function verifyLimits(builtin: BuiltinService, views: ViewRegistry, root: vscode.Uri, status: vscode.StatusBarItem): Promise<void> {
  const config = () => vscode.workspace.getConfiguration("cInsight.builtin");
  const api = vscode.window as any;
  const { showWarningMessage, showInformationMessage, showInputBox, showQuickPick, showErrorMessage } = api;
  let pick = "", confirm = false;
  let destination = 0;
  let cancelInput = false, refreshDuringInput = false;
  let cancelAdvice = false, ignoredBudget = false;
  const steps: string[] = [];
  const receipts: string[] = [];
  const dismiss = (message: string, actions: string[]) => {
    if (!message.includes('"cInsight.builtin.maximum')) return;
    assert.deepEqual(actions, ["OK", "Open Settings (JSON)"]);
    steps.push("receipt");
    receipts.push(message);
    return actions[0];
  };
  api.showInformationMessage = async (message: string, ...actions: string[]) => dismiss(message, actions);
  const errors: string[] = [];
  api.showQuickPick = async (rows: vscode.QuickPickItem[], options: vscode.QuickPickOptions) => {
    if (rows.some(row => row.label.includes("Review Skipped Files"))) {
      steps.push("status");
      const actions = rows.filter(row => row.kind !== vscode.QuickPickItemKind.Separator);
      if (ignoredBudget || !builtin.status.skipReasons?.budget) {
        assert.match(actions[0].label, /Review File Size Limit/);
        assert.match(actions[1].label, /Review Skipped Files \(1\)/);
        assert(!actions.some(row => row.label.includes("Review Index Budget")));
        return ignoredBudget ? undefined : actions[0];
      }
      assert.match(actions[0].label, /Review Index Budget/);
      assert.match(actions[1].label, /Review File Size Limit/);
      assert.match(actions[2].label, /Review Skipped Files/);
      assert.match(actions[0].detail!, /Estimated budget with headroom: 48 MiB/);
      return refreshDuringInput ? acceptQuickInput(showQuickPick(rows, options)) : actions[0];
    }
    if (options.title?.startsWith("File size limit:")) {
      assert.match(options.title, /2.00 MiB.*1 affected/);
      assert.deepEqual(rows.map(row => row.label), ["Increase File Size Limit…", "Allow Larger Files Individually…", "Check Index Exclusions"]);
      return rows.find(row => row.label.includes(pick));
    }
    if (options.title === "Allow Larger Files Individually…") {
      assert(options.canPickMany);
      assert.equal(rows.length, 1);
      assert.match(rows[0].label, /large\.c$/);
      return rows;
    }
    if (rows[0].label === "Increase Index Budget…") {
      steps.push("advice");
      assert.match(options.title!, /16.00 MiB/);
      assert.match(rows[0].detail!, /Omitted models: .*48 MiB/);
      assert.equal(rows[1].label, "Check Index Exclusions");
      if (cancelAdvice) return;
      return refreshDuringInput ? acceptQuickInput(showQuickPick(rows, options)) : rows[0];
    }
    assert.notEqual(rows[0].label, "Done", "A receipt must not open another Quick Pick");
    if (rows[0].label === "This Workspace Only") {
      steps.push("scope");
      assert.match(options.placeHolder!, /Next, enter/);
      if (options.title!.startsWith("Increase Index Budget")) {
        assert.match(options.title!, /Workspace: 16 MiB/);
        assert.match(rows[1].detail!, /Overridden here: 16 MiB/);
      }
      assert.match(rows[0].detail!, /memory use/);
      assert.match(rows[0].description!, /fixture\.code-workspace$/);
      assert.equal(rows[1].label, "Set as User Default");
      if (refreshDuringInput) return acceptQuickInput(showQuickPick(rows, options));
      return rows[destination];
    }
    const option = rows.find(row => row.label.includes(pick));
    assert(option, "No file option: " + pick);
    return options?.canPickMany ? [option] : option;
  };
  api.showInputBox = async (options: vscode.InputBoxOptions) => {
    steps.push("input");
    assert(options.title!.startsWith(destination === 1 ? "Set as User Default" : "This Workspace Only"));
    assert.match(options.prompt!, /memory use/);
    assert(options.validateInput!("0")); assert(options.validateInput!("1048576"));
    assert(!options.validateInput!(options.value!));
    if (refreshDuringInput) {
      const input = showInputBox(options);
      const before = builtin.status.skipRevision;
      await builtin.refresh();
      assert.notEqual(builtin.status.skipRevision, before);
      return acceptQuickInput(input);
    }
    return cancelInput ? undefined : options.value;
  };
  api.showWarningMessage = async (_message: string, options: any, ...items: string[]) => {
    if (typeof options === "string") return dismiss(_message, [options, ...items]);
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
  const tooltip = () => (status.tooltip as vscode.MarkdownString).value;
  const samples: { phase: string; usage: string }[] = [];
  const observer = builtin.onDidChangeProgress(({ progress }) => {
    if (progress?.files && progress.operation !== "incremental") {
      samples.push({ phase: progress.phase, usage: tooltip().match(/Index model budget: ([^\n]+)/)?.[1] ?? "" });
    }
  });
  const waitBudget = async (value: number) => {
    const limit = Date.now() + 10000;
    while (Date.now() < limit && (!builtin.status.available || !tooltip().includes("/ " + value + ".00 MiB"))) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(builtin.status.maximumBytes, value * MiB);
    assert(tooltip().includes("/ " + value + ".00 MiB"), tooltip());
    assert(!tooltip().includes("pending index update"));
  };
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
    const scans = builtin.status.fullScans!;
    const host = builtin as unknown as { worker: import("node:worker_threads").Worker };
    const originalWorker = host.worker;
    const { generation, skipRevision } = builtin.status;
    assert.equal(originalWorker.resourceLimits?.maxOldGenerationSizeMb, 256);
    await set("maximumIndexSize", 32);
    assert.match(tooltip(), /Configured budget: 32.00 MiB \(pending index update\)/);
    assert.equal(status.text, "$(clock) C Insight: Pending update");
    assert.equal(status.backgroundColor, undefined);
    assert.equal(status.command, "cInsight.setup");
    await set("maximumIndexSize", 64);
    await waitBudget(64);
    assert.equal(host.worker.resourceLimits?.maxOldGenerationSizeMb, 512, "CI-REG-071: use the larger heap before synchronizing");
    assert.equal(originalWorker.threadId, -1);
    assert(builtin.status.generation! > generation!);
    assert(builtin.status.skipRevision! > skipRevision!);
    const grown = host.worker;
    assert.equal(status.text, "$(check) C Insight");
    assert.match(tooltip(), /Budget source: Workspace/);
    assert.equal(builtin.status.fullScans, scans + 1);
    await config().update("maximumIndexSize", 128, vscode.ConfigurationTarget.Global);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(builtin.status.fullScans, scans + 1);
    assert(builtin.status.available);
    assert.equal(builtin.status.maximumBytes, 64 * MiB);
    assert.equal(host.worker, grown, "Shadowed values must not recycle the worker");
    await set("maximumIndexSize", undefined);
    await waitBudget(128);
    assert.equal(host.worker.resourceLimits?.maxOldGenerationSizeMb, 1024);
    const largest = host.worker;
    assert.match(tooltip(), /Budget source: User/);
    console.log("BUILTIN_BUDGET: pending, merged updates and shadowed values passed");
    await vscode.workspace.fs.writeFile(large, Buffer.from("/*" + "x".repeat(2 * MiB) + "*/\nint big_file_marker;"));
    await builtin.refresh();
    assert.equal(builtin.status.skipReasons?.size, 1);
    pick = "Allow Larger Files";
    await vscode.commands.executeCommand("cInsight.setup");
    assert.deepEqual(errors, []);
    assert.equal(builtin.fileLimits.size, 0, "Cancelling the exception must not write it");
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
    pick = "Increase File Size";
    await vscode.commands.executeCommand("cInsight.setup");
    assert.deepEqual(errors, []);
    assert.equal(config().inspect("maximumFileSize")?.workspaceValue, 3);
    assert.equal(config().inspect("maximumFileSize")?.globalValue, original[1]?.globalValue);
    assert.equal(builtin.status.skipReasons?.size, undefined);
    // Long identifiers make large packed models without a large symbol count.
    await set("maximumIndexSize", 16);
    await waitBudget(16);
    assert.equal(host.worker, largest, "Reducing the model budget does not require a new worker");
    // An unrelated size omission must remain visible when budget warnings are muted.
    await vscode.workspace.fs.writeFile(large, Buffer.alloc(3 * MiB + 1, 32));
    for (const [n, uri] of batch.entries()) {
      const contents = Array.from({ length: 1000 }, (_, i) => `int marker_${n}_${i}_${"x".repeat(950)};`).join("\n");
      await vscode.workspace.fs.writeFile(uri, Buffer.from(contents));
    }
    await builtin.refresh();
    assert(builtin.status.budgetSkippedBytes! > 0);
    assert.equal(builtin.status.skipReasons?.size, 1);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    const increase = async (fromStatus = false) => {
      steps.length = 0;
      if (fromStatus) {
        assert.equal(status.command, "cInsight.setup");
        await vscode.commands.executeCommand("cInsight.setup");
        assert.deepEqual(errors, []);
      } else await act(roots().find(node => node.label.startsWith("Increase Index Budget")));
      const expected = fromStatus ? ["status", "advice"] : [];
      if (!cancelAdvice) expected.push("scope");
      if (!cancelAdvice && destination >= 0) {
        expected.push("input");
        if (!cancelInput) expected.push("receipt");
      }
      assert.deepEqual(steps, expected);
    };
    cancelAdvice = true;
    await increase(true);
    cancelAdvice = false;
    const rules = await builtin.skipPage({ reason: "budget", offset: 0, revision: builtin.status.skipRevision! });
    assert(rules.length);
    await builtin.setIgnoredRules(rules, true);
    ignoredBudget = true;
    steps.length = 0;
    await vscode.commands.executeCommand("cInsight.setup");
    assert.deepEqual(steps, ["status"]);
    await builtin.setIgnoredRules(rules, false);
    ignoredBudget = false;
    destination = -1;
    await increase();
    destination = 0;
    cancelInput = true;
    await increase();
    cancelInput = false;
    assert.equal(config().get("maximumIndexSize"), 16);
    assert.equal(config().inspect("maximumIndexSize")?.globalValue, 128);
    destination = 1;
    const scansBefore = builtin.status.fullScans!;
    await increase();
    const userValue = config().inspect<number>("maximumIndexSize")?.globalValue;
    assert(userValue && userValue > 16 && userValue !== 128);
    assert.equal(config().get("maximumIndexSize"), 16);
    assert.match(receipts.at(-1)!, /Saved to User Settings.*Effective here: 16 MiB \(Workspace\).*Overridden here: 16/);
    assert.equal(builtin.status.fullScans, scansBefore);
    destination = 0;
    refreshDuringInput = true;
    samples.length = 0;
    const editor = vscode.window.activeTextEditor;
    await increase(true);
    assert.equal(vscode.window.activeTextEditor, editor, "OK must only dismiss the notification");
    assert.match(receipts.at(-1)!, /Saved to Workspace Settings.*Effective here: \d+ MiB \(Workspace\).*"cInsight\.builtin\.maximumIndexSize".*fixture\.code-workspace.*memory use/);
    assert.equal(builtin.status.fullScans, scansBefore + 2);
    assert.equal(config().inspect("maximumIndexSize")?.globalValue, userValue);
    assert(Number(config().inspect("maximumIndexSize")?.workspaceValue) > 16);
    assert.equal(builtin.status.budgetSkippedBytes, 0);
    assert.equal(builtin.status.skipReasons?.size, 1);
    console.log("BUILTIN_BUDGET_MENU: priority, cancel, ignore, restore and native status-bar Quick Picks passed.");
    const finalUsage = tooltip().match(/Index model budget: ([^\n]+)/)![1].trim();
    const total = config().get<number>("maximumIndexSize");
    const live = samples.filter(sample => sample.usage.includes("/ " + total + ".00 MiB"));
    assert(live.some(s => s.phase === "files" && s.usage.startsWith("0 B / ")));
    assert(live.some(s => s.phase === "organizing" && s.usage.includes(finalUsage)));
    assert(live.every(s => s.usage.includes("Current pass, not yet committed")));
    assert(!finalUsage.includes("not yet committed"));
    console.log("BUILTIN_BUDGET_LIVE:", JSON.stringify(live), "committed:", finalUsage);
    console.log("BUILTIN_INDEX_LIMITS: cancel, scoped exception, revoke, confirmed workspace file and model increases and automatic reconciliation passed.");
  } finally {
    observer.dispose();
    Object.assign(api, { showWarningMessage, showInformationMessage, showInputBox, showQuickPick, showErrorMessage });
    await Promise.all([large, ...batch].map(uri => vscode.workspace.fs.delete(uri).then(undefined, () => undefined)));
    await config().update("maximumIndexSize", original[0]?.globalValue, vscode.ConfigurationTarget.Global);
    for (const key of ["maximumIndexSize", "maximumFileSize"]) await config().update(key, undefined, vscode.ConfigurationTarget.Workspace);
    builtin.invalidate();
    await builtin.whenIdle();
  }
}
