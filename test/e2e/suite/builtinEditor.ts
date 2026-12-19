import assert from "node:assert/strict";
import * as vscode from "vscode";

export async function verifyBuiltinEditor(doc: vscode.TextDocument, position: vscode.Position): Promise<void> {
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
  console.log("BUILTIN_NATIVE: navigation, hover, highlights, symbols and call hierarchy passed.");
}
