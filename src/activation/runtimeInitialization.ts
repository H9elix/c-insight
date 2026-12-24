import type { InsightLogger } from "../diagnostics/logger";
import * as vscode from "vscode";
import { AnalysisEngine } from "../analysis/analysisEngine";
import { parseAnalysisEngine } from "../analysis/analysisEngineModel";
import { analysisEngineDisplayName } from "../analysis/enginePresentation";
import { MicrosoftSemanticProvider } from "../analysis/microsoftSemanticProvider";
import { ClangdManager } from "../clangd/clangdManager";
import { CONTEXT_KEYS } from "../ids";

export async function initializeContextKeys(engine: AnalysisEngine, pending = false): Promise<void> {
  await Promise.all([
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.ACTIVE, true),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.ENGINE_SELECTED, !pending),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.CLANGD_ENGINE, !pending && engine === "clangd"),
    vscode.commands.executeCommand("setContext", CONTEXT_KEYS.BUILTIN_ENGINE, engine === "builtin"),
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
  output: InsightLogger,
  showMicrosoftNotice: () => void,
): Promise<void> {
  parseAnalysisEngine(engine);
  if (engine === "builtin") {
    output.info("Engine", "Analysis engine: Built-in Index");
    return;
  }
  if (engine === "microsoft") {
    await new MicrosoftSemanticProvider().activate();
    manager.useMicrosoftProvider();
    output.info("Engine", `Analysis engine: ${analysisEngineDisplayName(engine)}`);
    showMicrosoftNotice();
    return;
  }
  await manager.start();
}
