import assert from "node:assert/strict";
import * as vscode from "vscode";
import { manageEditorProviders } from "../../../src/builtin/editorIntegration";
import { decodeSemanticTokens } from "../../../src/views/sourceHighlight";

async function nativeColors(doc: vscode.TextDocument, range?: vscode.Range) {
  const legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend>("vscode.provideDocumentSemanticTokensLegend", doc.uri);
  const tokens = range
    ? await vscode.commands.executeCommand<vscode.SemanticTokens>("vscode.provideDocumentRangeSemanticTokens", doc.uri, range)
    : await vscode.commands.executeCommand<vscode.SemanticTokens>("vscode.provideDocumentSemanticTokens", doc.uri);
  assert(tokens?.data.length && legend.tokenModifiers.includes("indirectCall"));
  return decodeSemanticTokens(tokens.data, legend, 0, doc.lineCount);
}

async function verifyRegistrationLifecycle(): Promise<void> {
  const guards: Array<() => boolean> = [], transitions: string[][] = [];
  let external = false, released = 0;
  const registration = manageEditorProviders(active => {
    guards.push(active);
    return [new vscode.Disposable(() => { released++; })];
  }, conflicts => transitions.push(conflicts), () => external ? ["ms-vscode.cpptools"] : []);
  try {
    assert(guards[0]());
    external = true;
    assert(!guards[0](), "Drop the pending answer immediately when an external service activates");
    await Promise.resolve();
    assert.equal(released, 1);
    external = false;
    const deadline = Date.now() + 3000;
    while (guards.length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
    assert.deepEqual(transitions, [["ms-vscode.cpptools"], []]);
    assert(!guards[0]() && guards[1](), "Only the restored provider generation may respond");
  } finally { registration.dispose(); }
  assert(!guards[1]());
  assert.equal(released, 2);
}

export async function verifyBuiltinEditor(doc: vscode.TextDocument, position: vscode.Position): Promise<void> {
  await verifyRegistrationLifecycle();
  const full = await nativeColors(doc);
  const visible = await nativeColors(doc, doc.lineAt(position.line).range);
  assert.deepEqual([...visible.keys()], [position.line]);
  assert.deepEqual(visible.get(position.line), full.get(position.line));
  assert(full.get(position.line)?.some(t => t.start === position.character && t.type === "function"));
  const query = <T>(command: string) => vscode.commands.executeCommand<T[]>(command, doc.uri, position);
  const definitions = await query<vscode.Location>("vscode.executeDefinitionProvider");
  assert.equal(definitions.length, 1);
  assert(definitions[0].uri.path.endsWith("/api.c"));
  const declarations = await query<vscode.Location>("vscode.executeDeclarationProvider");
  assert(declarations.some(entry => entry.uri.path.endsWith("/api.h")));
  const refs = await query<vscode.Location>("vscode.executeReferenceProvider");
  assert.equal(refs.filter(entry => entry.uri.path === doc.uri.path).length, 2);
  const hover = await query<vscode.Hover>("vscode.executeHoverProvider");
  assert(hover.some(item => item.contents.some(content => typeof content !== "string" && content.value.includes("report"))));
  const marks = await query<vscode.DocumentHighlight>("vscode.executeDocumentHighlights");
  assert.equal(marks.length, 2);
  assert(marks.every(mark => mark.kind === vscode.DocumentHighlightKind.Text));
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", doc.uri);
  assert(symbols.some(symbol => symbol.name === "main" && symbol.kind === vscode.SymbolKind.Function));
  const workspace = await vscode.commands.executeCommand<vscode.SymbolInformation[]>("vscode.executeWorkspaceSymbolProvider", "report");
  assert(workspace.some(symbol => symbol.name === "report" && symbol.location.uri.path.endsWith("/api.c")));
  const completions = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider",
    doc.uri, position.translate(0, 2));
  const report = completions.items.filter(item => item.label === "report" && item.kind === vscode.CompletionItemKind.Function);
  assert.equal(report.length, 1);
  assert.equal(report[0].insertText, "report");
  assert.match(report[0].detail!, /api\.[ch]/);
  const roots = await query<vscode.CallHierarchyItem>("vscode.prepareCallHierarchy");
  assert.equal(roots[0].name, "report");
  const incoming = await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[]>("vscode.provideIncomingCalls", roots[0]);
  assert.equal(incoming[0].from.name, "main");
  assert.equal(incoming[0].fromRanges.length, 2);
  const outgoing = await vscode.commands.executeCommand<vscode.CallHierarchyOutgoingCall[]>("vscode.provideOutgoingCalls", incoming[0].from);
  assert.equal(outgoing[0].to.name, "report");
  assert.equal(outgoing[0].fromRanges.length, 2);
  console.log("BUILTIN_NATIVE: navigation, hover, uniform highlights, symbols, completion and call hierarchy passed.");
}

export async function verifyDirtyEditor(doc: vscode.TextDocument): Promise<void> {
  const start = doc.getText().length;
  const source = "\ntypedef struct { int cmd_id; } Detail;\nvoid probe(Detail *p, int cmd_id) { p[0].cmd_id = cmd_id; }\n";
  const edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, doc.positionAt(start), source);
  assert(await vscode.workspace.applyEdit(edit));
  try {
    const field = doc.positionAt(start + source.indexOf(".cmd_id") + 1);
    const spans = (await nativeColors(doc)).get(field.line)!;
    const names = spans.filter(t => doc.lineAt(field.line).text.slice(t.start, t.start + t.length) === "cmd_id");
    assert.deepEqual(names.map(t => t.type), ["parameter", "property", "parameter"]);
    assert.deepEqual(names.map(t => t.modifiers.includes("modification")), [false, true, false]);
    const suggestions = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", doc.uri, field, ".");
    assert(suggestions.items.some(item => item.label === "cmd_id" && item.kind === vscode.CompletionItemKind.Field));
    const highlights = (position: vscode.Position) =>
      vscode.commands.executeCommand<vscode.DocumentHighlight[]>("vscode.executeDocumentHighlights", doc.uri, position);
    const offsets = (marks: vscode.DocumentHighlight[]) => marks.map(mark => doc.offsetAt(mark.range.start) - start).sort((a, b) => a - b);
    const occurrences = [...source.matchAll(/cmd_id/g)].map(match => match.index!);
    assert.deepEqual(offsets(await highlights(field)), [occurrences[0], occurrences[2]]);
    assert.deepEqual(offsets(await highlights(doc.positionAt(start + occurrences[3]))), [occurrences[1], occurrences[3]]);
  } finally {
    const restore = new vscode.WorkspaceEdit();
    restore.delete(doc.uri, new vscode.Range(doc.positionAt(start), doc.positionAt(start + source.length)));
    assert(await vscode.workspace.applyEdit(restore));
  }
  assert(!(await nativeColors(doc)).has(doc.positionAt(start).line + 2));
  console.log("BUILTIN_NATIVE_DIRTY: semantic colors, subscripted member completion and field/parameter isolation passed.");
}
