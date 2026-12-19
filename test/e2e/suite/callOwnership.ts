import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { CallHierarchyRepository } from "../../../src/callHierarchy/callHierarchyRepository";
import type { ViewRegistry } from "../../../src/views/viewRegistry";

export async function run(): Promise<void> {
  await vscode.extensions.getExtension("H9elix.c-insight")!.activate();
  const { analysis, callRepository: calls, views } = (await vscode.commands.executeCommand<{
    views: ViewRegistry;
    analysis: AnalysisService; callRepository: CallHierarchyRepository;
  }>("cInsight.test.builtinRuntime"))!;
  const engine = analysis.analysisEngine;
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, "main.c");
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  const at = (line: number, word: string) => new vscode.Position(line - 1, doc.lineAt(line - 1).text.indexOf(word) + 1);
  if (engine === "builtin") await vscode.commands.executeCommand("cInsight.builtin.updateIndex");
  const deadline = Date.now() + 40000;
  while (!(await analysis.definition(uri, at(11, "target"))).length) {
    assert(Date.now() < deadline);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (engine === "microsoft") {
    while (!(await calls.prepare(uri, at(2, "target"))).length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  for (const [line, word] of [[2, "target"], [11, "local"], [8, "param"], [10, "unused"], [1, "fn"], [8, "run"]] as const) {
    const start = performance.now();
    const pos = at(line, word);
    const roots = await calls.prepare(uri, pos, undefined, { macroCallers: true, localCallers: true });
    const incoming = roots[0] ? await calls.incomingResult(roots[0]) : undefined;
    const outgoing = word === "run" && roots[0] ? await calls.outgoing(roots[0]) : [];
    const sites = (ranges: Array<{ start: { line: number } }>) => ranges.map(r => r.start.line + 1);
    console.log("OWNERS", engine, word, JSON.stringify({ root: roots[0]?.raw.name, ms: Math.round(performance.now() - start),
      incoming: incoming?.calls.map(c => [c.from.name, sites(c.fromRanges)]), outgoing: outgoing.map(c => [c.to.name, sites(c.fromRanges)]) }));
    if (word === "target" || word === "fn") {
      assert(incoming);
      const grouped = new Map(incoming.calls.map(c => [c.from.name.split("(")[0], sites(c.fromRanges)]));
      assert.deepEqual(grouped.get("global_ops"), [6]);
      assert.deepEqual(grouped.get("run"), word === "target" ? [11, 14, 16, 18, 19] : [14]);
    }
    if (word === "local" || word === "param" || word === "unused") {
      assert(incoming?.localDefinition);
      assert.equal(incoming.localDefinition.owner.name.split("(")[0], "run");
      assert.equal(incoming.localDefinition.range.start.line, line - 1);
      assert.deepEqual(sites(incoming.calls.flatMap(c => c.fromRanges)), word === "local" ? [12, 16, 17] : word === "param" ? [11] : []);
      if (word === "local") {
        const [use] = await calls.prepare(uri, at(17, "local"), undefined, { localCallers: true });
        assert.equal(use.key, roots[0].key);
        const parents = await calls.incoming(analysis.callNode(incoming.localDefinition.owner));
        assert(parents.some(p => p.from.name.startsWith("main")));
      }
    }
    if (word === "run") {
      const supplement = await calls.microsoftFunctionValues(roots[0], outgoing, () => true);
      const all = [...outgoing, ...supplement.additions];
      const targets = all.filter(c => c.to.name.startsWith("target")).flatMap(c => sites(c.fromRanges)).sort((a, b) => a - b);
      console.log("OWNERS", engine, "supplement", JSON.stringify({ targets, partial: supplement.partial }));
      assert.deepEqual(targets, [11, 14, 16, 18, 19]);
    }
  }
  for (const direction of ["incoming", "outgoing"] as const) {
    const local = direction === "incoming";
    const pos = local ? at(17, "local") : at(8, "run");
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos) });
    editor.selection = new vscode.Selection(pos, pos);
    await vscode.commands.executeCommand(local ? "cInsight.showIncomingCalls" : "cInsight.showOutgoingCalls");
    const tree = local ? views.callers : views.callees;
    const until = Date.now() + 12000;
    const rows = () => tree.getRoots().find(r => r.callNode)?.children?.filter(c => c.location) ?? [];
    while (rows().length < (local ? 4 : 7) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100));
    console.log("OWNERS", engine, direction, JSON.stringify(rows().map(row => [row.label, row.location?.range.start.line])));
    assert.deepEqual(rows().map(row => row.location!.range.start.line + 1), local ? [11, 12, 16, 17] : [11, 14, 16, 17, 18, 19, 19]);
    assert.equal(rows().filter(row => row.callPath).length, local ? 1 : 3);
    if (local) {
      assert(rows()[0].callPath && rows()[0].label.includes(" · "));
      assert.equal(views.callHierarchyInteractionState().loadedIncoming, 4, "root plus three uses");
      assert((await tree.getChildren(rows()[0])).some(row => row.label.startsWith("main")));
    }
  }
}
