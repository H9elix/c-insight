import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("H9elix.c-insight"); assert(extension);
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  assert(!commands.includes("cInsight.test.builtinRuntime"), "Invalid startup must stop before registering runtime hooks");
  assert(!commands.includes("cInsight.test.projectFilesController"), "Invalid startup must not initialize normal controllers");
  assert.equal(vscode.workspace.getConfiguration("cInsight").get("engine"), "tree-sitter", "Settings must not be rewritten");
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  assert(!existsSync(path.join(root, "clangd-was-started")), "Invalid engine must never probe or start clangd");
  assert(!existsSync(path.join(root, ".c-insight")), "Invalid engine must not build an index");
  console.log("INVALID_ENGINE_STARTUP", JSON.stringify({ rejected: "tree-sitter", clangdStarted: false, runtimeInitialized: false, settingsUnchanged: true }));
}
