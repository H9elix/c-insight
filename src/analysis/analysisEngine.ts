import * as vscode from "vscode";
import { COMMANDS } from "../ids";
import { parseAnalysisEngine, InvalidAnalysisEngineError, type AnalysisEngine } from "./analysisEngineModel";

export type { AnalysisEngine } from "./analysisEngineModel";

export function configuredAnalysisEngine(): AnalysisEngine {
  return parseAnalysisEngine(vscode.workspace
    .getConfiguration("cInsight")
    .get<unknown>("engine", "clangd"));
}

/** Called only by activation/configuration events, never by a background getter. */
export function showInvalidAnalysisEngine(error: unknown, activeEngine?: AnalysisEngine): void {
  const value = error instanceof InvalidAnalysisEngineError ? error.value : String(error);
  const message = activeEngine
    ? vscode.l10n.t("Invalid cInsight.engine value {value}. Use clangd, microsoft or builtin. The running engine remains {engine}; correct the setting and Reload Window.", { value, engine: activeEngine })
    : vscode.l10n.t("C Insight cannot start with cInsight.engine={value}. Use clangd, microsoft or builtin. Correct the setting and Reload Window.", { value });
  const settings = vscode.l10n.t("Open Settings");
  const change = vscode.l10n.t("Switch Analysis Engine…");
  void vscode.window.showErrorMessage(message, settings, change).then(choice => {
    if (choice === change) void vscode.commands.executeCommand(COMMANDS.SELECT_ENGINE);
    if (choice === settings) void vscode.commands.executeCommand("workbench.action.openSettings", "@id:cInsight.engine");
  });
}

export function isMicrosoftEngine(): boolean {
  return configuredAnalysisEngine() === "microsoft";
}
