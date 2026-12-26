import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import * as vscode from "vscode";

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
  const { showQuickPick, showInformationMessage, showWarningMessage } = api;
  let prompts = 0, accept = false;
  let user = false, confirmProfile = false, move = false;
  const messages: string[] = [];
  api.showQuickPick = async (items, options) => {
    if (options?.title?.includes("Confirm User Settings")) return confirmProfile ? items[0] : undefined;
    if (options?.title?.includes("Change Color Destination")) return move ? items[0] : undefined;
    if (!options?.title?.includes("Sync Code Preview")) return;
    prompts++;
    return accept ? items[user ? 1 : 0] : undefined;
  };
  api.showWarningMessage = api.showInformationMessage = async message => { messages.push(message); console.log(message); };
  try {
    const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension);
    await extension.activate();
    // --extensionTestsPath gives each process in-memory Memento storage.
    // Carry just this workspace's serialized backup between the two hosts.
    const runtime = await vscode.commands.executeCommand<{ workspaceState: vscode.Memento }>("cInsight.test.builtinRuntime");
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
      await update("cInsight.codePreview.colorScheme", "theme");
      await until(() => !rules()?.["type:c"], "Fixed palette not released");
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
        await update("cInsight.codePreview.colorScheme", "fixed-dark");
        await until(() => rules()?.["function:c"]?.foreground === "#DCDCAA", "Folder palette missing");
        await vscode.commands.executeCommand("cInsight.restoreEditorColors");
        await until(() => !config().get(flag) && !rules() && !syntaxRules(), "Folder restore failed");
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
    }
    assert.equal(config().inspect(semantic)?.globalValue, undefined);
    assert.equal(config().inspect(syntax)?.globalValue, undefined);
    assert(!messages.some(message => message.includes("sync paused")));
    console.log("CI-REG-020 EDITOR_COLOR_SYNC", phase);
  } finally { Object.assign(api, { showQuickPick, showInformationMessage, showWarningMessage }); }
}
