import { DEFAULT_SEARCH_OPTIONS } from "../../../src/textSearch/searchModel";
import assert from "node:assert/strict";
import { readFile, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function run(): Promise<void> {
  const api = vscode.window as unknown as Record<string, (...args: any[]) => any>;
  const {createOutputChannel, showInformationMessage} = api;
  const lines: string[] = [];
  let prompts = 0;
  api.createOutputChannel = (name: string, ...args: unknown[]) => name === "C Insight"
    ? {appendLine: (line: string) => lines.push(line), dispose() {}, show() {}}
    : createOutputChannel(name, ...args);
  api.showInformationMessage = async (_message: string, ...actions: {action?: string}[]) => {
    const later = actions.find(item => item.action === "later");
    if (later) prompts++;
    return later;
  };
  const seen = (pattern: string) => lines.some(line => line.includes(pattern));
  async function expect(...patterns: string[]) {
    for (let i = 0; i < 160 && !patterns.every(seen); i++) await wait(50);
    assert(patterns.every(seen), `Missing ${patterns.join(", ")}:\n${lines.join("\n")}`);
  }
  try {
    await vscode.extensions.getExtension("H9elix.c-insight")!.activate();
    const set = (level: string) => vscode.workspace.getConfiguration("cInsight")
      .update("logLevel", level, vscode.ConfigurationTarget.Workspace);
    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const db = join(root, "compile_commands.json");
    const data = await readFile(db, "utf8");
    assert(!seen("[DEBUG]"));
    await set("debug");
    await expect("baseline=ready");
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(root, "main.c")));
    await editor.edit(edit => edit.insert(new vscode.Position(0, 0), "// SECRET_SOURCE\n"));
    await expect("edited=main.c");
    await wait(900);
    assert.equal(prompts, 0);
    await editor.document.save();
    await expect("saved=main.c");
    await wait(900);
    assert.equal(prompts, 0);
    assert(!seen("event=changed"));
    assert(!seen("SECRET_") && !seen(root));
    lines.length = 0;
    await writeFile(join(root, "build", "compile_commands.json"), data);
    await expect("path=build/compile_commands.json", "decision=skip");
    assert.equal(prompts, 0);

    const change = async (act: () => Promise<void>, expected: string) => {
      lines.length = 0;
      const before = prompts;
      await act();
      await expect("decision=prompt-restart", "choice=later", expected);
      assert.equal(prompts, before + 1);
      assert(!seen("SECRET_") && !seen(root));
    };
    await change(() => utimes(db, new Date(), new Date()), "contentChanged=false entriesChanged=false");
    await change(() => writeFile(db, data), "contentChanged=false entriesChanged=false");
    await change(() => writeFile(db, JSON.stringify(JSON.parse(data), null, 2)), "contentChanged=true entriesChanged=false");
    const macro = data.replace("VALUE=1", "VALUE=2");
    await change(() => writeFile(db, macro), "categories=defines");
    const includes = macro.replace('"-c"', '"-Iprivate","-c"');
    await change(() => writeFile(db, includes), "categories=includes");
    await change(async () => {
      for (let i = 0; i < 3; i++) { await writeFile(db, includes); await wait(130); }
    }, "debounce=reset");
    await change(() => writeFile(db, "["), "comparison=unknown reason=invalid-json");
    await change(() => unlink(db), "active=build/compile_commands.json");
    await expect("baseline=ready");
    await change(() => writeFile(db, data), "activeAfter=true");
    await expect("baseline=ready");
    await set("off");
    await wait(300);
    lines.length = 0;
    const count = prompts;
    await writeFile(db, data);
    await wait(1400);
    assert.equal(prompts, count + 1);
    assert.equal(lines.length, 0);
    await set("debug");
    await expect("baseline=ready");
    assert(!seen("Starting clangd"));
    editor.selection = new vscode.Selection(1, 5, 1, 5);
    await vscode.commands.executeCommand("cInsight.test.definitionAtCursor");
    await expect("[Query]", "method=textDocument/definition", "completed durationMs=");
    await vscode.commands.executeCommand("cInsight.searchText");
    const send = (message: object) => vscode.commands.executeCommand("cInsight.test.textSearchMessage", message);
    await send({type:"input", ...DEFAULT_SEARCH_OPTIONS, scope:"workspace", query:"SECRET_SOURCE", replacement:"SECRET_REPLACEMENT"});
    await send({type:"search"});
    await expect("[Search]", "matches=1", "timings=");
    assert(!seen("SECRET_") && !seen(root));
    console.log("LOGGING: passed", prompts, "database prompts");
  } finally {
    api.createOutputChannel = createOutputChannel;
    api.showInformationMessage = showInformationMessage;
  }
}
