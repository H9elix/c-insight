import assert from "node:assert/strict";
import * as vscode from "vscode";
import iconv from "iconv-lite";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import { supportsDocumentEncoding } from "../../../src/utils/sourceLocationGuard";

export async function verifyUnloadedSymbols(builtin: BuiltinService, analysis: AnalysisService, root: vscode.Uri, views: ViewRegistry): Promise<void> {
  assert.equal(supportsDocumentEncoding("1.99.3"), false);
  assert.equal(supportsDocumentEncoding("1.100.0"), true);
  const previous = vscode.window.activeTextEditor;
  const cases = ["preview", "open", "context"].map(action => ({
    action, name: "ci_cold_" + action, file: vscode.Uri.joinPath(root, "ci_cold_" + action + ".c"),
  }));
  try {
    for (const { name, file } of cases) {
      await vscode.workspace.fs.writeFile(file, Buffer.from(`// 中文\r\n\r\nint ${name}(void) { return 0; }\r\n`));
    }
    await builtin.refresh();
    for (const { action, name, file } of cases) {
      const symbol = (await analysis.workspaceSymbols(name)).find(result => result.name === name);
      assert.equal(symbol?.location.uri, file.toString());
      const range = analysis.toVsRange(symbol.location.range);
      const node = { label: symbol.name, location: { uri: file, range }, previewMode: "definition", contextValue: "workspaceSymbolLocation" };
      assert(!vscode.workspace.textDocuments.some(doc => doc.uri.toString() === file.toString()));
      const activate = (intent: string) => vscode.commands.executeCommand("cInsight.activateTreeLocation", node, "cInsight.workspaceSymbols", intent);
      if (action === "preview") {
        await activate("preview");
        assert.equal(views.preview.sessionState()?.uri, file.toString());
        assert.equal(vscode.window.activeTextEditor?.document, previous?.document);
      }
      if (action === "context") await vscode.commands.executeCommand("cInsight.openLocation", node);
      else await activate("open");
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.uri.toString(), file.toString());
      assert(editor?.selection.active.isEqual(new vscode.Position(2, 4)));
      if (action === "context") {
        assert(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), "// unsaved\r\n")));
        await assert.rejects(Promise.resolve(activate("open")), /changed/);
        assert(editor.document.isDirty && editor.document.getText().startsWith("// unsaved"));
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      }
    }
    console.log("CI-REG-077: unopened UTF-8 symbol preview, editor jump and Open Location passed.");
  } finally {
    if (previous && !previous.document.isClosed) await vscode.window.showTextDocument(previous.document);
    for (const { file } of cases) await vscode.workspace.fs.delete(file);
    builtin.invalidate();
  }
}

export async function verifyEncoding(builtin: BuiltinService, analysis: AnalysisService, root: vscode.Uri, status: vscode.StatusBarItem, views: ViewRegistry): Promise<void> {
  const config = vscode.workspace.getConfiguration("files", root);
  const keys = ["encoding", "autoGuessEncoding", "candidateGuessEncodings"];
  const originals = keys.map(key => config.inspect(key)?.workspaceValue);
  const header = vscode.Uri.joinPath(root, "encoding-guard.h"), source = vscode.Uri.joinPath(root, "encoding-caller.c");
  const text = '/* 中文注释：跨文件查询。 */\r\n#include "encoding-guard.h"\r\nint encoded_caller(int n) { CI_ENCODING_GUARD(n); return n; }\r\n';
  const scopeKey = () => (builtin as unknown as { indexScope(): { key: string } }).indexScope().key;
  const set = async (key: string, value: unknown) => {
    const previousScope = scopeKey();
    let changed = false;
    const listener = vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration(`files.${key}`, root)) changed = true; });
    try {
      await config.update(key, value, vscode.ConfigurationTarget.Workspace);
      const deadline = Date.now() + 5000;
      while (!changed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert(changed, `Encoding configuration event missing: ${key}`);
      assert.notEqual(scopeKey(), previousScope, `Warm snapshot compatibility must include files.${key}`);
    } finally { listener.dispose(); }
  };
  try {
    await vscode.workspace.fs.writeFile(header, iconv.encode("/* 中文注释：检查输入并返回。 */\r\n#define CI_ENCODING_GUARD(n) if (!(n)) return -1\r\n", "gbk"));
    await vscode.workspace.fs.writeFile(source, iconv.encode(text, "gbk"));
    builtin.invalidate();
    await builtin.whenIdle();
    assert.equal((await analysis.workspaceSymbols("CI_ENCODING_GUARD")).length, 0);
    assert((builtin.status.skipReasons?.encoding ?? 0) >= 2);
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    assert.equal(status.text, "$(warning) C Insight: 1 issue");
    assert.equal(status.backgroundColor?.id, "statusBarItem.warningBackground");
    assert.equal(status.command, "cInsight.setup");
    const tooltip = (status.tooltip as vscode.MarkdownString).value;
    assert.match(tooltip, /Notes:.*Macro expansion/s);
    assert(tooltip.includes(`${builtin.status.skipped} files were skipped`));
    const api = vscode.window as any, original = api.showQuickPick;
    let pick = "Review Skipped Files";
    let repair: string | undefined;
    const flow: string[] = [];
    api.showQuickPick = async (items: vscode.QuickPickItem[], options: vscode.QuickPickOptions) => {
      if (items.some(row => row.label.includes("Review Skipped Files"))) {
        const actions = items.filter(row => row.kind !== vscode.QuickPickItemKind.Separator);
        assert.match(actions[0].label, /Resolve Decoding Failures/);
        assert.match(actions[1].label, /Review Skipped Files/);
        if (repair) { flow.push("status"); return actions[0]; }
      }
      if (repair && options.title?.startsWith("Resolve Decoding Failures")) {
        flow.push("advice");
        assert.equal(items[0].label, "Set Index Encoding for Selected Files…");
        assert.equal(items.at(-1)?.label, "Retry Selected Files");
        return items.find(row => row.label.includes(repair!));
      }
      if (repair && options.canPickMany) {
        flow.push("files");
        assert(items.every(row => row.label.includes("encoding-")));
        return items;
      }
      if (repair && options.title?.startsWith("Index encoding ·")) {
        flow.push("codec");
        return;
      }
      if (items[0].label === "This Workspace Only") {
        assert.equal(items[1].label, "Set as User Default");
        assert.match(items[0].detail!, /GB18030/);
        return items[0];
      }
      const item = items.find(row => row.label.includes(pick));
      assert(item, `Missing option: ${pick}`);
      return item;
    };
    const act = async (group: string, name: string, option: string) => {
      const node = views.status.getRoots().flatMap(root => root.children ?? [])
        .find(node => node.id === "builtin-skips")?.children?.find(node => node.id === "builtin-skips:" + group);
      assert(node, group);
      const command = (await views.status.getChildren(node)).find(item => item.label === name)?.command;
      assert(command, name);
      pick = option;
      await vscode.commands.executeCommand(command.command, ...command.arguments!);
    };
    try {
      await vscode.commands.executeCommand("cInsight.setup");
      repair = "Set Index Encoding";
      await vscode.commands.executeCommand("cInsight.setup");
      assert.deepEqual(flow, ["status", "advice", "files", "codec"]);
      assert.equal(builtin.fileEncodings.size, 0);
      flow.length = 0;
      repair = "Retry Selected Files";
      await vscode.commands.executeCommand("cInsight.setup");
      assert.deepEqual(flow, ["status", "advice", "files"]);
      repair = undefined;
      const scans = builtin.status.fullScans, generation = builtin.status.generation;
      await act("encoding", "encoding-guard.h", "Ignore This Warning");
      assert.equal(status.backgroundColor?.id, "statusBarItem.warningBackground");
      await act("encoding", "encoding-caller.c", "Ignore This Warning");
      assert.equal(builtin.status.ignoredReasons?.encoding, 2);
      assert.equal(status.backgroundColor?.id, undefined);
      assert.equal(builtin.status.generation, generation);
      assert.equal(builtin.status.fullScans, scans);
      await act("ignored", "encoding-caller.c", "Restore This Warning");
      assert.equal(status.backgroundColor?.id, "statusBarItem.warningBackground");
      await act("ignored", "encoding-guard.h", "Restore This Warning");
      // File watchers can deliver both creations during retry. Observe the requested
      // URI separately from the number of coalesced filesystem notifications.
      const retry = builtin.retryFile, retried: string[] = [];
      builtin.retryFile = uri => { retried.push(uri.toString()); return retry.call(builtin, uri); };
      try { await act("encoding", "encoding-guard.h", "Retry This File"); }
      finally { builtin.retryFile = retry; }
      assert.deepEqual(retried, [header.toString()]);
      assert.equal(builtin.status.updateMode, "incremental");
      assert.equal(builtin.status.fullScans, scans);
      const key = "gb18030Fallback";
      const config = () => vscode.workspace.getConfiguration("cInsight.builtin", header);
      const original = config().inspect(key);
      try {
        await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
        repair = "Enable GB18030 Fallback";
        await vscode.commands.executeCommand("cInsight.setup");
        repair = undefined;
        assert.equal(config().inspect(key)?.workspaceValue, true);
        assert.equal(config().inspect(key)?.globalValue, original?.globalValue);
        assert.equal((await builtin.fileCoverage([header.toString()]))[0], "indexed");
      } finally {
        await config().update(key, original?.workspaceValue, vscode.ConfigurationTarget.Workspace);
        await builtin.whenIdle();
      }
    } finally { api.showQuickPick = original; }
    await set("encoding", "gbk");
    assert.equal((await analysis.workspaceSymbols("CI_ENCODING_GUARD")).length, 1, "Encoding change must invalidate unchanged disk files");
    await set("encoding", "utf8"); await set("autoGuessEncoding", true); await set("candidateGuessEncodings", ["utf8", "gb2312"]);
    const position = new vscode.Position(2, text.split("\r\n")[2].indexOf("CI_ENCODING_GUARD"));
    const definitions = await analysis.definition(source, position);
    assert.equal(definitions[0].uri.toString(), header.toString()); assert.equal(definitions[0].range.start.line, 1);
    assert.equal((await analysis.references(source, position, false)).length, 1);
    const roots = await analysis.prepareCallHierarchy(source, position);
    assert.equal((await analysis.incomingCalls(roots[0]))[0].from.name, "encoded_caller");
    assert(!vscode.workspace.textDocuments.some(document => document.uri.toString() === header.toString() || document.uri.toString() === source.toString()), "Disk indexing must not open encoded documents");
    assert(builtin.status.guessedFiles! >= 2);
    await set("candidateGuessEncodings", ["utf8"]);
    assert.equal((await analysis.workspaceSymbols("CI_ENCODING_GUARD")).length, 0, "Candidate-only change must recheck cached models");
    await verifySparseEncoding(builtin, analysis, root, views);
    console.log("BUILTIN_INDEX_ENCODING: unopened GBK headers, disk macro callers/references, live encoding/guess/candidate changes and no bulk document opens passed.");
  } finally {
    for (let i = 0; i < keys.length; i++) await config.update(keys[i], originals[i], vscode.ConfigurationTarget.Workspace);
    await vscode.workspace.fs.delete(header); await vscode.workspace.fs.delete(source);
    builtin.invalidate();
  }
}

async function verifySparseEncoding(builtin: BuiltinService, analysis: AnalysisService, root: vscode.Uri, views: ViewRegistry): Promise<void> {
  const api = vscode.window as any;
  const { showQuickPick, showErrorMessage, showInformationMessage, showWarningMessage } = api;
  const config = vscode.workspace.getConfiguration("cInsight.builtin", root);
  const key = "gb18030Fallback", previous = config.inspect(key)?.workspaceValue;
  const ambiguous = vscode.Uri.joinPath(root, "sparse-a.h"), short = vscode.Uri.joinPath(root, "sparse-b.h");
  const uris = [ambiguous, short].map(uri => uri.toString());
  const bytes = ["注", "中文"].map((s, i) => iconv.encode(`/* ${s} */ int sparse_guard_${i};\n`, "gbk"));
  const commands = () => views.status.getRoots().flatMap(node => node.children ?? []);
  const errors: string[] = [];
  let names: string[] = [], codec: string | undefined;
  const act = async (entry: string, files: string[], encoding?: string) => {
    names = files; codec = encoding;
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    const command = commands().find(node => node.command?.arguments?.[0] === entry)?.command;
    assert(command, entry);
    await vscode.commands.executeCommand(command.command, ...command.arguments!);
    assert.deepEqual(errors, []);
  };
  try {
    await vscode.workspace.fs.writeFile(ambiguous, bytes[0]);
    await vscode.workspace.fs.writeFile(short, bytes[1]);
    await builtin.refresh();
    assert.equal((await builtin.fileCoverage(uris))[0], "indexed");
    assert.equal((await analysis.workspaceSymbols("sparse_guard_1")).length, 0);
    const scans = builtin.status.fullScans;
    api.showErrorMessage = (s: string) => { errors.push(s); };
    api.showInformationMessage = () => Promise.resolve();
    api.showQuickPick = (items: vscode.QuickPickItem[], options: vscode.QuickPickOptions) => {
      if (options.canPickMany) {
        const selected = items.filter(item => names.some(name => item.label.endsWith(name)));
        assert.equal(selected.length, names.length);
        return selected;
      }
      return items.find(item => (item as {op?: string}).op === "encoding" || item.label === codec || item.label === "Set Index Encoding…");
    };
    await act("batch", ["sparse-b.h"]);
    assert.equal(builtin.fileEncodings.size, 0, "cancel must not save a rule");
    const group = commands().find(node => node.id === "builtin-skips")?.children?.find(node => node.id === "builtin-skips:encoding");
    assert(group);
    const single = (await views.status.getChildren(group)).find(row => row.label === "sparse-b.h")?.command;
    assert(single);
    codec = "GBK";
    await vscode.commands.executeCommand(single.command, ...single.arguments!);
    assert.equal(builtin.fileEncodings.get(uris[1]), "gbk");
    await act("sources", ["sparse-a.h", "sparse-b.h"], "GBK");
    assert.equal(builtin.status.manualEncodingFiles, 2);
    assert.equal(builtin.status.fullScans, scans);
    assert.deepEqual(await builtin.fileCoverage(uris), ["indexed", "indexed"]);
    assert(!vscode.workspace.textDocuments.some(doc => uris.includes(doc.uri.toString())));
    await act("encodings", ["sparse-a.h", "sparse-b.h"], "Restore Automatic Detection");
    assert.equal(builtin.fileEncodings.size, 0);
    assert.equal((await analysis.workspaceSymbols("sparse_guard_1")).length, 0);
    await act("batch", ["sparse-b.h", "encoding-guard.h"], "GBK");
    assert.equal(builtin.status.manualEncodingFiles, 2);
    await act("encodings", ["sparse-b.h", "encoding-guard.h"], "Restore Automatic Detection");
    await config.update(key, true, vscode.ConfigurationTarget.Workspace);
    await builtin.refresh();
    assert((builtin.status.gb18030Files ?? 0) >= 3);
    const warnings: string[] = [];
    api.showWarningMessage = (s: string) => { warnings.push(s); return Promise.resolve(); };
    const symbol = (await analysis.workspaceSymbols("sparse_guard_1"))[0];
    const location = { uri: short, range: analysis.toVsRange(symbol.location.range) };
    const preview = views.preview.showLocation(location, "definition", symbol.name);
    if (supportsDocumentEncoding(vscode.version)) {
      await preview;
      assert.equal(vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uris[1])?.getText(), iconv.decode(bytes[1], "gbk"));
    } else {
      await assert.rejects(preview, /Reopen the file with encoding GB18030/);
      assert.equal(warnings.length, 1);
    }
    const existing = await vscode.workspace.openTextDocument(ambiguous);
    const before = existing.getText();
    assert(before.includes("ע"));
    await act("sources", ["sparse-a.h"], "GBK");
    const manual = (await analysis.workspaceSymbols("sparse_guard_0"))[0];
    const target = { uri: ambiguous, range: analysis.toVsRange(manual.location.range) };
    const count = warnings.length;
    for (let n = 0; n < 2; n++) await assert.rejects(views.preview.showLocation(target, "definition"), /Reopen the file with encoding GBK/);
    assert.equal(warnings.length, count + 1);
    assert.equal(existing.getText(), before);
    await act("encodings", ["sparse-a.h"], "Restore Automatic Detection");
    assert.equal(vscode.workspace.getConfiguration("files", root).get("encoding"), "utf8");
    assert(Buffer.from(await vscode.workspace.fs.readFile(short)).equals(bytes[1]));
    console.log("CI-REG-064: sparse GBK fallback, manual/batch repair, cancellation, restoring automatic mode and preview passed.");
  } finally {
    Object.assign(api, { showQuickPick, showErrorMessage, showInformationMessage, showWarningMessage });
    await config.update(key, previous, vscode.ConfigurationTarget.Workspace);
    await vscode.workspace.fs.delete(short); await vscode.workspace.fs.delete(ambiguous);
    builtin.invalidate();
  }
}
