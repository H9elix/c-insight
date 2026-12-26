import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import * as vscode from "vscode";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { TreeNode } from "../../../src/views/treeNode";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, message: string) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && !predicate()) await pause(60);
  assert(predicate(), message);
}

export async function run(): Promise<void> {
  const phase = process.env.COLOR_TEST;
  const config = () => vscode.workspace.getConfiguration();
  const update = (key: string, value: unknown) => config().update(key, value, vscode.ConfigurationTarget.Workspace);
  const flag = "cInsight.editor.syncPreviewColors";
  const semantic = "editor.semanticTokenColorCustomizations";
  const syntax = "editor.tokenColorCustomizations";
  const rules = () => config().inspect<any>(semantic)?.workspaceValue?.rules;
  const syntaxRules = () => config().inspect<any>(syntax)?.workspaceValue?.["[*]"]?.textMateRules;
  const api = vscode.window as unknown as Record<string, (...args: any[]) => any>;
  const { showQuickPick, showInformationMessage, showWarningMessage, showInputBox } = api;
  let prompts = 0, accept = false;
  let user = false, confirmProfile = false, move = false;
  let preset: string | undefined, saveScope: vscode.ConfigurationTarget | undefined;
  const messages: string[] = [];
  api.showQuickPick = async (items, options) => {
    if (options?.title === "Switch Color Preset…") return items.find((item: any) => item.value === preset);
    if (options?.title?.includes("cInsight.codePreview.") || options?.title?.startsWith("Adjust Semantic Timeout…")) {
      return items.find((item: any) => item.target === saveScope);
    }
    if (options?.title === "Configure Preview Highlighting…") return items[1];
    if (options?.title?.includes("Confirm User Settings")) return confirmProfile ? items[0] : undefined;
    if (options?.title?.includes("Change Color Destination")) return move ? items[0] : undefined;
    if (!options?.title?.includes("Sync Code Preview")) return;
    prompts++;
    return accept ? items[user ? 1 : 0] : undefined;
  };
  api.showWarningMessage = api.showInformationMessage = async message => { messages.push(message); console.log(message); };
  api.showInputBox = async options => {
    if (!options?.title?.includes("Adjust Semantic Timeout")) return showInputBox(options);
    assert(options.validateInput("99"));
    assert(options.validateInput("10001"));
    assert.equal(options.validateInput("800"), undefined);
    return "800";
  };
  try {
    const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension);
    await extension.activate();
    // --extensionTestsPath gives each process in-memory Memento storage.
    // Carry just this workspace's serialized backup between the two hosts.
    const runtime = await vscode.commands.executeCommand<{ workspaceState: vscode.Memento; views: ViewRegistry; analysis: AnalysisService }>("cInsight.test.builtinRuntime");
    const diagnostics = runtime!.views.status;
    const root = () => diagnostics.getRoots().find(item => item.id === "cInsight.colors.root");
    assert.equal(root()?.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const entry = (label: string) => root()?.children?.flatMap(item => item.children ?? []).find(item => item.label === label);
    const runAction = async (label: string) => {
      const command = entry(label)?.command;
      assert(command, label);
      await vscode.commands.executeCommand(command.command, ...command.arguments ?? []);
    };
    const saved = vscode.workspace.workspaceFile?.fsPath + ".test-backup";
    const stateKey = "editorColorSync.v1";
    if (phase === "restore") {
      await runtime!.workspaceState.update(stateKey, JSON.parse(await readFile(saved, "utf8")));
      await update("cInsight.codePreview.colorScheme", "fixed-light");
      await until(() => rules()?.["function:cpp"]?.foreground === "#795E26", "Did not resume after restart");
      assert.equal(prompts, 0);
      assert.equal(messages.filter(s => s.includes("Semantic highlighting is off")).length, 0);
      const modified = { ...rules(), "variable:c": "#123456" };
      delete modified["method:cpp"];
      await update(semantic, { rules: modified });
      await update("cInsight.codePreview.tokenColors", { function: "#eeeeee" });
      await until(() => rules()?.["function:c"]?.foreground === "#EEEEEE", "Custom update failed");
      assert.equal(rules()["variable:c"], "#123456");
      assert.equal(rules()["method:cpp"], undefined);
      await until(() => entry("Preserved manual edits")?.description === "2", "Manual edits missing");
      assert.deepEqual(entry("Preserved manual edits")?.children?.map(node => node.label).sort(), ["method:cpp", "variable:c"]);
      await update("cInsight.codePreview.colorScheme", "theme");
      await until(() => !rules()?.["type:c"], "Fixed palette not released");
      await until(() => entry("Custom colors")?.description === "1 / 39", "Missing customization");
      await until(() => Number(entry("Managed semantic rules")?.description) < 10, "Counted dormant selectors");
      assert.equal(rules()["function:c"].foreground, "#EEEEEE");
      await update(flag, false);
      await until(() => !syntaxRules(), "Switch-off did not restore syntax settings");
      assert.deepEqual({ ...rules() }, { "function:c": "#110011", "variable:c": "#123456" });
      assert.equal(config().get("editor.semanticHighlighting.enabled"), false);
      assert.equal(messages.filter(s => s.includes("background brightness")).length, 1);
    } else {
      const enable = () => vscode.commands.executeCommand("cInsight.syncPreviewColors");
      await enable();
      assert.equal(prompts, 1); assert.equal(config().get(flag), false);
      accept = true;
      await enable();
      await until(() => !!config().get(flag), "Enable command did not write the switch");
      if (phase === "folder") {
        assert.equal(syntaxRules(), undefined);
        await until(() => entry("Managed semantic rules")?.description === "0", "Theme must not count reserved selectors");
        preset = "fixed-dark";
        await runAction("Switch Color Preset…");
        assert.equal(config().get("cInsight.codePreview.colorScheme"), "theme", "Cancelled scope wrote a setting");
        saveScope = vscode.ConfigurationTarget.Workspace;
        await runAction("Switch Color Preset…");
        await until(() => rules()?.["function:c"]?.foreground === "#DCDCAA", "Folder palette missing");
        await until(() => Number(entry("Managed semantic rules")?.description) === Object.keys(rules()).length, "Wrong semantic count");
        assert.equal(Number(entry("Managed TextMate rules")?.description), syntaxRules().length);
        await runAction("Restore Original Editor Colors");
        await until(() => !config().get(flag) && !rules() && !syntaxRules(), "Folder restore failed");
        await until(() => !entry("Restore Original Editor Colors"), "Stale restore action");
        await runAction("Configure Preview Highlighting…");
        await until(() => entry("Semantic highlighting")?.description === "Disabled", "Preview setting not updated");
        assert.equal(config().get("cInsight.codePreview.semanticHighlighting"), false);
        await update("cInsight.codePreview.semanticHighlighting", undefined);
        saveScope = vscode.ConfigurationTarget.Global;
        await runAction("Adjust Semantic Timeout…");
        await until(() => entry("Semantic timeout")?.description === "800 ms (Built-in Index: 250 ms)", "Incorrect timeout");
        assert.equal(config().inspect("cInsight.codePreview.semanticTokenTimeout")?.globalValue, 800);
        assert.equal(config().inspect("cInsight.codePreview.semanticTokenTimeout")?.workspaceValue, undefined);
        await config().update("cInsight.codePreview.semanticTokenTimeout", undefined, vscode.ConfigurationTarget.Global);
      } else {
        await until(() => rules()?.["function:c"]?.foreground === "#E7C279", "Missing workspace palette");
        assert(syntaxRules()?.length > 10);
        assert.equal(messages.filter(s => s.includes("Semantic highlighting is off")).length, 1);
        await pause(500);
        await writeFile(saved, JSON.stringify(runtime!.workspaceState.get(stateKey)));
      }
      assert.equal(prompts, 2);
    }
    if (phase === "folder") {
      const global = (key: string, value: unknown) => config().update(key, value, vscode.ConfigurationTarget.Global);
      const userRules = () => config().inspect<any>(semantic)?.globalValue?.rules;
      const previous = { rules: { "function:c": "#AAAAAA", "type:go": "#999999" } };
      const existing = { textMateRules: [{ scope: ["source.python"], settings: { foreground: "#123456" } }] };
      await global(semantic, previous);
      await global(syntax, existing);
      await update(semantic, { rules: { "function:c": "#333333" } });
      user = true;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      assert.equal(config().get(flag), false);
      assert.equal(userRules()["function:c"], "#AAAAAA");
      confirmProfile = true;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      await until(() => userRules()["function:c"]?.foreground === "#DCDCAA", "User palette not applied");
      assert.equal(config().inspect(flag)?.globalValue, undefined, "Color destination must not set a global switch");
      assert.equal(config().inspect(flag)?.workspaceValue, true);
      assert.equal(rules()["function:c"], "#333333");
      assert.equal(syntaxRules(), undefined);
      assert(messages.some(message => message.includes("Workspace color rules take precedence")));
      await until(() => !!entry("Workspace overrides"), "Expected override in diagnostics");
      assert.match(entry("Color destination")!.description!, /^User Settings .*settings.json$/);
      await update("cInsight.codePreview.colorScheme", "source-dark");
      await until(() => userRules()["function:c"]?.foreground === "#E7C279", "User colors did not follow effective palette");
      await global(semantic, { rules: { ...userRules(), "type:cpp": "#654321" } });
      await vscode.commands.executeCommand("cInsight.restoreEditorColors");
      await until(() => userRules()["function:c"] === "#AAAAAA" && !config().get(flag), "User rules not restored");
      assert.equal(userRules()["type:cpp"], "#654321");
      assert.equal(userRules()["type:go"], "#999999");
      assert.equal(rules()["function:c"], "#333333");
      assert.deepEqual(JSON.parse(JSON.stringify(config().inspect(syntax)?.globalValue)), existing);
      assert.equal(messages.filter(message => message.includes("Workspace color rules take precedence")).length, 1);
      // With an inherited switch, changing the rule destination must
      // neither copy the switch to the workspace nor change its global value.
      await update(flag, undefined);
      await global(flag, true);
      await until(() => userRules()["function:c"]?.foreground === "#E7C279", "User switch should offer a rule destination");
      assert.equal(config().inspect(flag)?.workspaceValue, undefined);
      user = false;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      assert.equal(userRules()["function:c"]?.foreground, "#E7C279", "Cancelling a move changed User rules");
      move = true;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      await until(() => userRules()["function:c"] === "#AAAAAA" && rules()["function:c"]?.foreground === "#E7C279", "User -> Workspace move");
      user = true;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      await until(() => rules()["function:c"] === "#333333" && userRules()["function:c"]?.foreground === "#E7C279", "Workspace -> User move");
      assert.equal(config().inspect(flag)?.workspaceValue, undefined);
      assert.equal(config().inspect(flag)?.globalValue, true);
      // Simulate separate workspace Mementos sharing a single profile.
      const first = runtime!.workspaceState.get<{ userLease: string }>(stateKey);
      assert(first?.userLease);
      await runtime!.workspaceState.update(stateKey, undefined);
      await update("cInsight.codePreview.colorScheme", "fixed-dark");
      await pause(400);
      assert.equal(entry("Sync status")?.description, "Managed by another workspace");
      assert(!entry("Restore Original Editor Colors"), "Another workspace owns the backup");
      assert.equal(userRules()["function:c"].foreground, "#E7C279", "A second project must not auto-write");
      confirmProfile = false;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      assert.equal(userRules()["function:c"].foreground, "#E7C279");
      confirmProfile = true;
      await vscode.commands.executeCommand("cInsight.syncPreviewColors");
      await until(() => userRules()["function:c"].foreground === "#DCDCAA", "Confirmed takeover failed");
      const second = runtime!.workspaceState.get<{ userLease: string }>(stateKey);
      assert(second?.userLease && second.userLease !== first.userLease);
      await runtime!.workspaceState.update(stateKey, first);
      await vscode.commands.executeCommand("cInsight.restoreEditorColors");
      assert.equal(userRules()["function:c"].foreground, "#DCDCAA", "Previous project restored stale colors");
      await runtime!.workspaceState.update(stateKey, second);
      await global(flag, undefined);
      await until(() => userRules()["function:c"] === "#AAAAAA", "Clearing inherited switch did not restore User rules");
      await global(semantic, undefined);
      await global(syntax, undefined);
      await verifyPreviewEvidence(runtime!.views, runtime!.analysis, entry);
    }
    assert.equal(config().inspect(semantic)?.globalValue, undefined);
    assert.equal(config().inspect(syntax)?.globalValue, undefined);
    assert(!messages.some(message => message.includes("sync paused")));
    console.log("CI-REG-020 EDITOR_COLOR_SYNC", phase);
  } finally { Object.assign(api, { showQuickPick, showInformationMessage, showWarningMessage, showInputBox }); }
}

async function verifyPreviewEvidence(views: ViewRegistry, analysis: AnalysisService, entry: (label: string) => TreeNode | undefined) {
  const preview = views.preview;
  const colors = analysis.builtinColors!;
  const original = colors.tokens;
  const closed = new vscode.EventEmitter<void>();
  const events = new vscode.EventEmitter<void>();
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, "colors.c");
  await writeFile(uri.fsPath, "int one;\nint two;\nint end;\n");
  const show = (line: number) => preview.showLocation({ uri, range: new vscode.Range(line, 4, line, 7) }, "definition");
  let queries = 0;
  const data = Uint32Array.of(0, 4, 3, 8, 0);
  const webview = { html: "", onDidReceiveMessage: events.event, postMessage: async () => true };
  try {
    preview.createPresentation({ visible: true, onDidDispose: closed.event,
      onDidChangeVisibility: events.event, webview } as unknown as vscode.WebviewView);
    colors.tokens = async () => { queries++; return data; };
    await show(0);
    assert.match(webview.html, /sem-variable/);
    await until(() => !!entry("Last preview")?.description?.includes("emantic"), "Missing actual semantic result");
    const root = views.status.getRoots().find(node => node.id === "cInsight.colors.root")!;
    for (const child of await views.status.getChildren(root)) await views.status.getChildren(child);
    assert.equal(queries, 1, "Opening diagnostics queried the provider");
    colors.tokens = async () => { await pause(400); return data; };
    await show(1);
    await until(() => entry("Fallback reason")?.description === "Semantic token request timed out", "Timeout not reported");
    await pause(200);
    assert.equal(preview.colorResult?.reason, "timeout", "Late token response overrode reported fallback");
    let started = false;
    colors.tokens = async () => { started = true; await pause(150); return data; };
    const stale = show(0);
    await until(() => started, "Delayed token request did not start");
    colors.tokens = async () => new Uint32Array();
    await show(2);
    await stale;
    await until(() => entry("Fallback reason")?.description === "No semantic tokens for this range", "Stale result won");
    assert.equal(preview.colorResult?.semantic, false);
  } finally {
    colors.tokens = original;
    closed.fire(); closed.dispose(); events.dispose();
    preview.clear();
  }
}
