import assert from "node:assert/strict";
import * as vscode from "vscode";
import iconv from "iconv-lite";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { BuiltinService } from "../../../src/builtin/builtinService";

export async function verifyEncoding(builtin: BuiltinService, analysis: AnalysisService, root: vscode.Uri, status: vscode.StatusBarItem): Promise<void> {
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
