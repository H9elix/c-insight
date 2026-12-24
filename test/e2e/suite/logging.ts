import { DEFAULT_SEARCH_OPTIONS } from "../../../src/textSearch/searchModel";
import assert from "node:assert/strict";
import { readFile, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import type { RuntimeDiagnosticsSnapshot } from "../../../src/diagnostics/runtimeDiagnostics";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function hasMainSymbol(): Promise<boolean> {
  const rows = await vscode.commands.executeCommand<{label: string}[]>("cInsight.test.resultTreeInteraction", "cInsight.symbols");
  return rows.some(row => row.label.startsWith("main"));
}

// CI-REG-067: appending to a focused output panel produces real document and
// selection events. An in-memory channel alone cannot reproduce this loop.
async function checkOutputFocus(channel: vscode.OutputChannel, lines: string[], source: vscode.TextDocument, symbolsVisible: boolean) {
  const counters = async () => {
    const {counters} = await vscode.commands.executeCommand<RuntimeDiagnosticsSnapshot>("cInsight.test.runtimeDiagnostics");
    return [counters["navigation.editRefreshSuppressed"] ?? 0, counters["navigation.cursor.editSelectionSuppressed"] ?? 0];
  };
  const before = await counters();
  channel.show(true);
  await wait(350);
  assert.equal(vscode.window.activeTextEditor?.document, source);
  channel.show(false);
  for (let i = 0; i < 100 && vscode.window.activeTextEditor?.document.uri.scheme !== "output"; i++) await wait(50);
  const output = vscode.window.activeTextEditor?.document;
  assert(output && output.uri.scheme === "output", "The output panel must have focus");
  await vscode.commands.executeCommand("cursorBottom");
  await wait(500);
  const start = lines.length;
  const marker = "CI-REG-067 output event symbolsVisible=" + symbolsVisible;
  channel.appendLine(marker);
  for (let i = 0; i < 100 && !output.getText().includes(marker); i++) await wait(50);
  assert(output.getText().includes(marker), "The real channel must deliver the test line");
  await wait(900); // span several 250 ms log coalescing intervals
  assert.equal(vscode.window.activeTextEditor?.document, output);
  assert.deepEqual(lines.slice(start).filter(line => /\[(Refresh|DocumentSymbols|Editor|Query)\]/.test(line)), []);
  assert.deepEqual(await counters(), before, "Output events must not enter source edit suppression");
  if (symbolsVisible) assert(await hasMainSymbol(), "Focusing Output must preserve the source symbols");
  console.log("CI-REG-067: no source refresh from focused output; symbolsVisible=", symbolsVisible);
  return vscode.window.showTextDocument(source);
}

export async function run(): Promise<void> {
  const api = vscode.window as unknown as Record<string, (...args: any[]) => any>;
  const {createOutputChannel, showInformationMessage} = api;
  const lines: string[] = [];
  let prompts = 0;
  let output: vscode.OutputChannel | undefined;
  api.createOutputChannel = (name: string, ...args: unknown[]) => {
    const channel: vscode.OutputChannel = createOutputChannel(name, ...args);
    if (name !== "C Insight") return channel;
    output = channel;
    return {
      appendLine(line: string) { lines.push(line); channel.appendLine(line); },
      dispose() { channel.dispose(); },
      show(preserveFocus?: boolean) { channel.show(preserveFocus); },
    };
  };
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
    const source = await vscode.window.showTextDocument(vscode.Uri.file(join(root, "main.c")));
    assert(output);
    const editor = await checkOutputFocus(output, lines, source.document, false);
    await editor.edit(edit => edit.insert(new vscode.Position(0, 0), "// SECRET_SOURCE\n"));
    await expect("edited=main.c", "source changed; suppress edit refresh");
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
    await vscode.commands.executeCommand("cInsight.symbols.focus");
    await vscode.window.showTextDocument(source.document);
    for (let i = 0; i < 100 && !await hasMainSymbol(); i++) await wait(50);
    assert(await hasMainSymbol(), "The source symbols must be loaded before testing output focus");
    await checkOutputFocus(output, lines, source.document, true);
    console.log("LOGGING: passed", prompts, "database prompts");
  } finally {
    api.createOutputChannel = createOutputChannel;
    api.showInformationMessage = showInformationMessage;
  }
}
