import * as vscode from "vscode";
import { AnalysisEngine } from "../analysis/analysisEngine";
import { analysisEngineDisplayName } from "../analysis/enginePresentation";
import { MicrosoftSemanticProvider } from "../analysis/microsoftSemanticProvider";
import { ClangdManager } from "../clangd/clangdManager";
import { CONTEXT_KEYS } from "../ids";

export async function initializeContextKeys(engine: AnalysisEngine): Promise<void> {
  await Promise.all([
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.ACTIVE, true),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.CLANGD_ENGINE, engine === "clangd"),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.TREE_SITTER_ENGINE, engine === "tree-sitter"),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.CONTEXT_PINNED, false),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.PREVIEW_LOCKED, false),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.REFERENCES_PINNED, false),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.CALL_HIERARCHY_PINNED, false),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.PROJECT_FILES_LOCKED, false),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.DOCUMENT_SYMBOLS_LOCKED, false),
  ]);
}

export async function startAnalysisEngine(
  engine: AnalysisEngine,
  manager: ClangdManager,
  output: vscode.OutputChannel,
  showMicrosoftNotice: () => void,
): Promise<void> {
  if (engine === "tree-sitter") {
    output.appendLine("Analysis engine: Tree-sitter source index (initialized on first query)");
    return;
  }
  if (engine === "microsoft") {
    await new MicrosoftSemanticProvider().activate();
    manager.useMicrosoftProvider();
    output.appendLine(`Analysis engine: ${analysisEngineDisplayName(engine)}`);
    showMicrosoftNotice();
    return;
  }
  await manager.start();
}
