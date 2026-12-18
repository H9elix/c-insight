import assert from "node:assert/strict";
import * as vscode from "vscode";

export async function verifyBuiltinEditor(doc: vscode.TextDocument, position: vscode.Position): Promise<void> {
  const query = <T>(command: string) => vscode.commands.executeCommand<T[]>(command, doc.uri, position);
  const definitions = await query<vscode.Location>("vscode.executeDefinitionProvider");
  assert.equal(definitions.length, 1);
  assert(definitions[0].uri.path.endsWith("/api.c"));
}
