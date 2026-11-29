import * as vscode from "vscode";

export type AnalysisEngine = "clangd" | "microsoft" | "tree-sitter";

export function configuredAnalysisEngine(): AnalysisEngine {
  return vscode.workspace
    .getConfiguration("cInsight")
    .get<AnalysisEngine>("engine", "clangd");
}

export function isMicrosoftEngine(): boolean {
  return configuredAnalysisEngine() === "microsoft";
}
