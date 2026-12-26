import * as vscode from "vscode";
import { IndexProgressState } from "../clangd/indexProgress";
import { AnalysisReliability } from "./analysisReliability";
import { reliabilityStatusPresentation } from "./reliabilityStatusPresentation";
import { builtinWaitingState, type BuiltinIndexStats } from "../builtin/model";
import { builtinStatusPresentation } from "./builtinProgressPresentation";
import { COMMANDS } from "../ids";

export class ReliabilityStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );

  constructor(private readonly awaitingEngine = false) {
    this.item.name = vscode.l10n.t("C Insight analysis reliability");
    this.item.command = COMMANDS.OPEN_PROJECT_DIAGNOSTICS;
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
      this.item.command = COMMANDS.SETUP;
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      return;
    }
    if (source?.needsConsent) {
      this.item.text = source.needsRebuild ? vscode.l10n.t("C Insight: Rebuild needed") : vscode.l10n.t("C Insight: No index built");
      this.item.tooltip = [
        vscode.l10n.t("Built-in Index"), source.needsRebuild ? vscode.l10n.t("This project's index needs to be rebuilt.") :
          vscode.l10n.t("No index has been built for this project."),
        vscode.l10n.t("Build an index to browse definitions, declarations, references, calls and workspace symbols."),
        vscode.l10n.t("Click to build an index or switch analysis engines."),
      ].join("\n\n");
      this.item.command = COMMANDS.SETUP;
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      return;
    }
    const presentation = source
      ? builtinStatusPresentation(source)
      : reliabilityStatusPresentation(vscode.l10n, reliability, indexProgress);
    const waiting = builtinWaitingState(source);
    const problems = presentation.severity !== "normal";
    this.item.command = problems || waiting ? COMMANDS.SETUP : COMMANDS.OPEN_PROJECT_DIAGNOSTICS;
    const hint = problems ? vscode.l10n.t("Click to see how to resolve these issues.")
      : waiting ? vscode.l10n.t("Click for options to check the index.")
        : vscode.l10n.t("Click to open Project Diagnostics.");
    this.item.text = presentation.text;
    this.item.tooltip = new vscode.MarkdownString(
      [presentation.tooltip, hint].join("\n\n").replaceAll("\n", "  \n"),
    );
    this.item.backgroundColor =
      presentation.severity === "error"
        ? new vscode.ThemeColor("statusBarItem.errorBackground")
        : presentation.severity === "warning" || presentation.indexing
          ? new vscode.ThemeColor("statusBarItem.warningBackground")
          : undefined;
  }

  dispose(): void {
    this.item.dispose();
  }
}
