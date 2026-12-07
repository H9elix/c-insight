import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import type { ClangdManager } from "../../../src/clangd/clangdManager";
import type { ViewRegistry } from "../../../src/views/viewRegistry";
import { readConfiguration } from "../../../src/configuration/configuration";

export async function verifyRuntimeEngineConfiguration(analysis: AnalysisService, manager: ClangdManager, views: ViewRegistry): Promise<void> {
  const api = vscode.window as unknown as { showErrorMessage: (...args: any[]) => any; showInformationMessage: (...args: any[]) => any };
  const error = api.showErrorMessage, info = api.showInformationMessage, errors: string[] = [];
  api.showErrorMessage = (message: string) => { errors.push(message); return Promise.resolve(undefined); };
  api.showInformationMessage = () => Promise.resolve(undefined);
  const config = vscode.workspace.getConfiguration("cInsight"), original = config.get("engine");
  try {
    await config.update("engine", "tree-sitter", vscode.ConfigurationTarget.Workspace);
    const deadline = Date.now() + 5000;
    while (!errors.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert(errors.some(message => message.includes("Invalid cInsight.engine value") && message.includes("remains builtin")));
    assert.equal(vscode.workspace.getConfiguration("cInsight").get("engine"), "tree-sitter", "Invalid settings must not be rewritten");
    assert.equal(analysis.analysisEngine, "builtin"); assert.equal(manager.currentState, "stopped");
    assert.equal(readConfiguration().followCursor, false, "Generic UI configuration must remain readable");
    assert((await analysis.workspaceSymbols("report")).length > 0, "The running engine must remain queryable");
    await vscode.commands.executeCommand("cInsight.diagnostics.refresh");
    assert(views.status.getRoots().some(node => node.label.startsWith("Built-in Index:")), "Diagnostics must describe the actual engine, not the invalid pending setting");
    assert.equal(errors.length, 1, "Background queries and diagnostics must not repeat configuration errors");
    console.log("BUILTIN_INDEX_CONFIGURATION: invalid hot setting reported once, preserved running engine, queries and diagnostics, and never started clangd or rewrote settings.");
  } finally {
    await config.update("engine", original, vscode.ConfigurationTarget.Workspace);
    api.showErrorMessage = error; api.showInformationMessage = info;
  }
}
