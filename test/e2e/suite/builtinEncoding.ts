import assert from "node:assert/strict";
import * as vscode from "vscode";
import iconv from "iconv-lite";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { BuiltinService } from "../../../src/builtin/builtinService";
import type { ViewRegistry } from "../../../src/views/viewRegistry";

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
    api.showQuickPick = async (items: vscode.QuickPickItem[]) => {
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
    console.log("BUILTIN_INDEX_ENCODING: unopened GBK headers, disk macro callers/references, live encoding/guess/candidate changes and no bulk document opens passed.");
  } finally {
    for (let i = 0; i < keys.length; i++) await config.update(keys[i], originals[i], vscode.ConfigurationTarget.Workspace);
    await vscode.workspace.fs.delete(header); await vscode.workspace.fs.delete(source);
    builtin.invalidate();
  }
}
