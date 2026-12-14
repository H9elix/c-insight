import { IndexProgressState } from "../clangd/indexProgress";
import type { AnalysisReliability, ReliabilityIssue } from "./analysisReliability";

export type StatusSeverity = "normal" | "warning" | "error";

export interface ReliabilityStatusPresentation {
  text: string;
  tooltip: string;
  severity: StatusSeverity;
}

function defaultTooltip(problems: ReliabilityIssue[], notes: ReliabilityIssue[]): string {
  const issues = [...problems, ...notes];
  const tooltipLines = ["C Insight analysis reliability"];
  if (issues.length === 0) {
    tooltipLines.push("", "Project analysis is ready.");
  } else {
    tooltipLines.push(
      "",
      ...issues.map((issue) => `• ${issue.message}`),
      "",
      "Click to open Project Diagnostics.",
    );
  }
  return tooltipLines.join("\n");
}

export function reliabilityStatusPresentation(
  reliability: AnalysisReliability,
  indexProgress: IndexProgressState | undefined,
  renderTooltip = defaultTooltip,
): ReliabilityStatusPresentation {
  // Result completeness and engine health are different. Keep all issues in the
  // shared reliability model so empty result views can still signal uncertainty.
  const problems: ReliabilityIssue[] = [], notes: ReliabilityIssue[] = [];
  for (const issue of reliability.issues) {
    if (issue.code === "syntax-index" || issue.code === "source-index-partial") notes.push(issue);
    else problems.push(issue);
  }
  const tooltip = renderTooltip(problems, notes);
  if (reliability.level === "unavailable") {
    return {
      text: "$(error) C Insight unavailable",
      tooltip,
      severity: "error",
    };
  }
  if (indexProgress?.status === "indexing" || problems.some(issue => issue.code === "indexing")) {
    return {
      text: `$(sync~spin) C Insight: Indexing${
        indexProgress?.percentage === undefined
          ? ""
          : ` ${Math.round(indexProgress.percentage)}%`
      }`,
      tooltip,
      severity: "warning",
    };
  }
  if (reliability.level === "limited" && problems.length > 0) {
    if (problems.some(issue => issue.code === "source-index-updating")) return { text: "$(sync~spin) C Insight: Updating index", tooltip, severity: "warning" };
    return {
      text: `$(warning) C Insight: ${problems.length} issue${
        problems.length === 1 ? "" : "s"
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
