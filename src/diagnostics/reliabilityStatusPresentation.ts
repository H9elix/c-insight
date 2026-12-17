import type { l10n } from "vscode";
import { IndexProgressState } from "../clangd/indexProgress";
import type { AnalysisReliability, ReliabilityIssue } from "./analysisReliability";

export type StatusSeverity = "normal" | "warning" | "error";

export interface ReliabilityStatusPresentation {
  text: string;
  tooltip: string;
  severity: StatusSeverity;
  /** Visible index work uses a yellow background without adding a repair action. */
  indexing?: boolean;
}

type Messages = Pick<typeof l10n, "t">;

function defaultTooltip(l10n: Messages, problems: ReliabilityIssue[], notes: ReliabilityIssue[], activity?: string): string {
  const issues = [...problems, ...notes];
  const tooltipLines = [l10n.t("C Insight analysis reliability")];
  if (issues.length === 0) {
    tooltipLines.push("", activity ?? l10n.t("Project analysis is ready."));
  } else {
    tooltipLines.push(
      "",
      ...issues.map((issue) => `• ${issue.message}`),
    );
  }
  return tooltipLines.join("\n");
}

/** Only actionable issues affect the menu and problem count. */
export function statusProblems({ issues, activity }: AnalysisReliability): ReliabilityIssue[] {
  const problems = issues.filter(issue => {
    switch (issue.code) {
      case "indexing":
      case "source-index-updating":
      case "syntax-index": return false;
      case "source-index-partial": return issue.actionable === true;
      case "clangd-not-ready": return !activity;
      default: return true;
    }
  });
  return problems.sort((a, b) => Number(b.code === "clangd-not-ready") - Number(a.code === "clangd-not-ready"));
}

export function reliabilityStatusPresentation(
  l10n: Messages,
  reliability: AnalysisReliability,
  indexProgress: IndexProgressState | undefined,
  renderTooltip?: (problems: ReliabilityIssue[], notes: ReliabilityIssue[]) => string,
): ReliabilityStatusPresentation {
  // Result completeness and engine health are different. Keep all issues in the
  // shared reliability model so empty result views can still signal uncertainty.
  const problems = statusProblems(reliability);
  const notes = reliability.issues.filter(issue => !problems.includes(issue));
  const phase = reliability.activity === "restarting" ? l10n.t("Restarting")
    : reliability.activity === "starting" ? l10n.t("Starting") : undefined;
  const tooltip = renderTooltip?.(problems, notes) ?? defaultTooltip(l10n, problems, notes,
    phase ?? (indexProgress?.status === "indexing" ? l10n.t("Background indexing is in progress; workspace results may be incomplete.") : undefined));
  const severity = problems.length ? "warning" : "normal";
  if (phase) {
    return { text: `$(sync~spin) C Insight: ${phase}`, tooltip, severity };
  }
  if (reliability.level === "unavailable") {
    return {
      text: `$(error) ${l10n.t("C Insight unavailable")}`,
      tooltip,
      severity: "error",
    };
  }
  if (indexProgress?.status === "indexing" || reliability.issues.some(issue => issue.code === "indexing")) {
    return {
      text: `$(sync~spin) C Insight: Indexing${
        indexProgress?.percentage === undefined
          ? ""
          : ` ${Math.round(indexProgress.percentage)}%`
      }`,
      tooltip,
      severity,
      indexing: true,
    };
  }
  if (reliability.issues.some(issue => issue.code === "source-index-updating")) {
    return { text: `$(sync~spin) C Insight: ${l10n.t("Updating index")}`, tooltip, severity, indexing: true };
  }
  if (reliability.level === "limited" && problems.length > 0) {
    return {
      text: `$(warning) C Insight: ${
        problems.length === 1 ? l10n.t("1 issue") : l10n.t("{count} issues", { count: problems.length })
      }`,
      tooltip,
      severity: "warning",
    };
  }
  return {
    text: "$(check) C Insight",
    tooltip,
    severity: "normal",
  };
}
