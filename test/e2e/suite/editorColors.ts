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
  const messages: string[] = [];
  api.showQuickPick = async (items, options) => {
    if (!options?.title?.includes("Sync Code Preview")) return;
    prompts++;
    return accept ? items[0] : undefined;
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
    assert.equal(config().inspect(semantic)?.globalValue, undefined);
    assert.equal(config().inspect(syntax)?.globalValue, undefined);
    assert(!messages.some(message => message.includes("sync paused")));
    console.log("CI-REG-020 EDITOR_COLOR_SYNC", phase);
  } finally { Object.assign(api, { showQuickPick, showInformationMessage, showWarningMessage }); }
}
