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
  assert.match(JSON.stringify(hover), /report/);
  const marks = await query<vscode.DocumentHighlight>("vscode.executeDocumentHighlights");
  assert.equal(marks.length, 2);
  assert(marks.every(mark => mark.kind === vscode.DocumentHighlightKind.Text));
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", doc.uri);
  assert(symbols.some(symbol => symbol.name === "main" && symbol.kind === vscode.SymbolKind.Function));
  const workspace = await vscode.commands.executeCommand<vscode.SymbolInformation[]>("vscode.executeWorkspaceSymbolProvider", "report");
  assert(workspace.some(symbol => symbol.name === "report" && symbol.location.uri.path.endsWith("/api.c")));
}
