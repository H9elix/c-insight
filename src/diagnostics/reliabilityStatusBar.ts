import * as vscode from "vscode";
import { IndexProgressState } from "../clangd/indexProgress";
import { AnalysisReliability } from "./analysisReliability";
import { reliabilityStatusPresentation } from "./reliabilityStatusPresentation";
import type { BuiltinIndexStats } from "../builtin/model";
import { builtinStatusPresentation } from "./builtinProgressPresentation";

export class ReliabilityStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );

  constructor(private readonly awaitingEngine = false) {
    this.item.name = "C Insight Analysis Reliability";
    this.item.command = "cInsight.openProjectDiagnostics";
    this.item.show();
  }

  update(
    reliability: AnalysisReliability,
    indexProgress: IndexProgressState,
    source?: BuiltinIndexStats,
  ): void {
    if (this.awaitingEngine) {
      this.item.text = vscode.l10n.t("C Insight: No engine selected");
      this.item.tooltip = vscode.l10n.t("Select an analysis engine to browse C/C++ symbols.");
      this.item.command = "cInsight.selectEngine";
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      return;
    }
    const presentation = source
      ? builtinStatusPresentation(source)
      : reliabilityStatusPresentation(reliability, indexProgress);
    this.item.text = presentation.text;
    this.item.tooltip = new vscode.MarkdownString(
      presentation.tooltip.replaceAll("\n", "  \n"),
    );
    this.item.backgroundColor =
      presentation.severity === "error"
        ? new vscode.ThemeColor("statusBarItem.errorBackground")
        : presentation.severity === "warning"
          ? new vscode.ThemeColor("statusBarItem.warningBackground")
          : undefined;
  }

  dispose(): void {
    this.item.dispose();
  }
}
