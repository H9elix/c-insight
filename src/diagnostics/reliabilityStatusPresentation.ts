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
    );
  }
  return tooltipLines.join("\n");
}

/** The menu, status color and count must describe the same actionable issues. */
export function statusProblems({ issues, activity }: AnalysisReliability): ReliabilityIssue[] {
  const problems = issues.filter(issue => {
    switch (issue.code) {
      case "indexing":
      case "source-index-updating":
      case "syntax-index":
      case "source-index-partial": return false;
      case "clangd-not-ready": return !activity;
      default: return true;
    }
  });
  return problems.sort((a, b) => Number(b.code === "clangd-not-ready") - Number(a.code === "clangd-not-ready"));
}

export function reliabilityStatusPresentation(
  reliability: AnalysisReliability,
  indexProgress: IndexProgressState | undefined,
  renderTooltip = defaultTooltip,
): ReliabilityStatusPresentation {
  // Result completeness and engine health are different. Keep all issues in the
  // shared reliability model so empty result views can still signal uncertainty.
  const problems = statusProblems(reliability);
  const notes = reliability.issues.filter(issue => !problems.includes(issue));
  const tooltip = renderTooltip(problems, notes);
  const severity = problems.length ? "warning" : "normal";
  if (reliability.activity) {
    const phase = reliability.activity === "restarting" ? "Restarting" : "Starting";
    return { text: `$(sync~spin) C Insight: ${phase}`, tooltip, severity };
  }
  if (reliability.level === "unavailable") {
    return {
      text: "$(error) C Insight unavailable",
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
    };
  }
  if (reliability.issues.some(issue => issue.code === "source-index-updating")) {
    return { text: "$(sync~spin) C Insight: Updating index", tooltip, severity };
  }
  if (reliability.level === "limited" && problems.length > 0) {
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
