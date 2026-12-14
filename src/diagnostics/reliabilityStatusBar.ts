import * as vscode from "vscode";
import { IndexProgressState } from "../clangd/indexProgress";
import { AnalysisReliability } from "./analysisReliability";
import { reliabilityStatusPresentation } from "./reliabilityStatusPresentation";
import type { BuiltinIndexStats } from "../builtin/model";
import { showIndexActivity } from "../builtin/indexProgress";
import { progressPresentation, timingLines } from "./builtinProgressPresentation";

export class ReliabilityStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );

  constructor() {
    this.item.name = "C Insight Analysis Reliability";
    this.item.command = "cInsight.openProjectDiagnostics";
    this.item.show();
  }

  update(
    reliability: AnalysisReliability,
    indexProgress: IndexProgressState,
    source?: BuiltinIndexStats,
  ): void {
    // Diagnostics can lag a batch. Only the live builtin feed owns its spinner.
    const presentation = reliabilityStatusPresentation(
      source ? { ...reliability, issues: reliability.issues.filter(issue =>
        issue.code !== "indexing" && issue.code !== "source-index-updating") } : reliability,
      indexProgress,
    );
    if (source) {
      const lines = timingLines(source.timings);
      const current = source.progress;
      if (current && showIndexActivity(current)) {
        const { status, title, details } = progressPresentation(current, Boolean(source.available));
        presentation.text = `$(sync~spin) C Insight: ${status}`;
        presentation.severity = "warning";
        lines.unshift(title, ...details);
      }
      if (lines.length) presentation.tooltip = [vscode.l10n.t("Built-in Index"), ...lines, "", presentation.tooltip].join("\n");
    }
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
