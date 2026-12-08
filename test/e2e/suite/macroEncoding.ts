import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ClangdManager } from "../../../src/clangd/clangdManager";
import type { CallHierarchyRepository } from "../../../src/callHierarchy/callHierarchyRepository";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(action: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) { if (await action()) return; await pause(100); }
  assert.fail(label);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension); await extension.activate();
  const runtime = await vscode.commands.executeCommand<{ analysis: AnalysisService; manager: ClangdManager; callRepository: CallHierarchyRepository }>("cInsight.test.builtinRuntime"); assert(runtime);
  const { analysis, manager, callRepository } = runtime;
  const root = vscode.workspace.workspaceFolders![0].uri;
  for (const name of ["gbk-c", "gbk-cpp", "gb2312-crlf", "gb18030", "utf8", "ascii", "gbk-after", "gbk space"]) {
    const encoding = name === "utf8" || name === "ascii" ? "utf8" : name.startsWith("gb2312") ? "gb2312" : name === "gb18030" ? "gb18030" : "gbk";
    await vscode.workspace.getConfiguration("files").update("encoding", encoding, vscode.ConfigurationTarget.Workspace);
    const source = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, name, "a.c"));
    await vscode.window.showTextDocument(source);
    const client = await manager.start();
    const sourcePosition = source.positionAt(source.getText().indexOf("CHECK"));
    await waitFor(async () => (await analysis.references(source.uri, sourcePosition, false)).length === 2, `${name}: source references not indexed`);
    await waitFor(async () => manager.currentIndexProgress.status !== "indexing", `${name}: indexing did not finish`);
    const header = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, name, `${name}.h`));
    await vscode.window.showTextDocument(header);
    assert(name === "ascii" || header.getText().includes("中文注释"), `${name}: editor must decode the saved source`);
    for (const macro of ["CHECK", "VALUE"]) {
      const position = header.positionAt(header.getText().indexOf(macro));
      const before = analysis.requestTimingStats().byMethod["macro-encoding/textDocument/symbolInfo"]?.measured ?? 0;
      const original = await client.sendRequest<any[]>("textDocument/references", { textDocument: { uri: header.uri.toString() }, position, context: { includeDeclaration: false } });
      const refs = await analysis.references(header.uri, position, false);
      const expected = macro === "CHECK" ? 2 : 1;
      assert.equal(refs.length, expected, `${name}/${macro}: recover all references; issue=${analysis.macroEncodingIssue(header.uri)}`);
      assert(refs.every(item => item.uri.toString() === source.uri.toString()), `${name}: no fake anchor references`);
      const all = await analysis.references(header.uri, position, true);
      assert.equal(all.length, expected + 1, `${name}/${macro}: include the selected definition`);
      if (["utf8", "ascii", "gbk-after"].includes(name)) {
        assert.equal(original?.length, expected);
        assert.equal(analysis.requestTimingStats().byMethod["macro-encoding/textDocument/symbolInfo"]?.measured ?? 0, before, "Matching-byte controls must not probe");
      }
      const roots = await callRepository.prepare(header.uri, position, undefined, { macroCallers: true });
      assert.equal(roots.length, 1); assert(roots[0].macroCallerScope, "Keep macro caller identity");
      const calls = await callRepository.incoming(roots[0]);
      assert.equal(calls.reduce((sum, call) => sum + call.fromRanges.length, 0), expected, `${name}/${macro}: callers share recovered references`);
      assert.equal(vscode.workspace.textDocuments.some(doc => doc.uri.toString().includes(".c-insight-macro-")), false);
      assert.equal(vscode.languages.getDiagnostics().some(([uri]) => uri.toString().includes(".c-insight-macro-")), false);
      console.log(`CI-REG-061 ${name}/${macro}: original=${original?.length ?? 0}, recovered=${refs.length}, callers=${calls.length}`);
    }
  }
  assert((analysis.requestTimingStats().byMethod["macro-encoding/textDocument/symbolInfo"]?.measured ?? 0) > 0);
  console.log("CI-REG-061 production fallback passed with request concurrency=1.");
}
