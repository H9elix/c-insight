import type { BuiltinIndexStats } from "../builtin/model";

export type ReliabilityLevel = "reliable" | "limited" | "unavailable";

export type ReliabilityIssueCode =
  | "clangd-not-ready"
  | "indexing"
  | "no-compilation-database"
  | "no-compile-command"
  | "missing-includes"
  | "syntax-index"
  | "source-index-partial"
  | "source-index-cache"
  | "source-index-updating"
  | "source-index-update-failed"
  | "macro-encoding";

export interface ReliabilityIssue {
  code: ReliabilityIssueCode;
  message: string;
}

export interface AnalysisReliability {
  level: ReliabilityLevel;
  /** A startup transition still limits query results, but is not a fault. */
  activity?: "starting" | "restarting";
  issues: ReliabilityIssue[];
}

export function analysisReliabilityEqual(
  left: AnalysisReliability,
  right: AnalysisReliability,
): boolean {
  return left.level === right.level &&
    left.activity === right.activity &&
    left.issues.length === right.issues.length &&
    left.issues.every(
      (issue, index) =>
        issue.code === right.issues[index].code &&
        issue.message === right.issues[index].message,
    );
}

export interface ReliabilityInputs {
  clangdState: string;
  engineLabel?: string;
  indexStatus: "disabled" | "idle" | "indexing";
  indexPercentage?: number;
  hasCompilationDatabase: boolean;
  currentSourceFile: boolean;
  hasCompileCommand: boolean;
  missingIncludes: number;
  syntaxOnly?: boolean;
  sourceIndexSkipped?: number;
  sourceIndexCacheWarning?: string;
  sourceIndexUpdating?: boolean;
  sourceIndexUpdateError?: boolean;
  macroEncodingIssue?: string;
}

export function builtinReliability(source: BuiltinIndexStats, engineLabel: string): AnalysisReliability {
  return evaluateReliability({
    clangdState: source.state, engineLabel, syntaxOnly: true,
    indexStatus: source.state === "indexing" ? "indexing" : "idle",
    sourceIndexSkipped: source.skipped,
    sourceIndexCacheWarning: source.cacheWarning,
    sourceIndexUpdating: Boolean(source.available && source.updating && !source.updateError),
    sourceIndexUpdateError: Boolean(source.updateError),
    hasCompilationDatabase: false, currentSourceFile: false, hasCompileCommand: false, missingIncludes: 0,
  });
}

export function evaluateReliability(
  inputs: ReliabilityInputs,
): AnalysisReliability {
  const issues: ReliabilityIssue[] = [];
  if (inputs.macroEncodingIssue) issues.push({ code: "macro-encoding", message: inputs.macroEncodingIssue });
  if (inputs.syntaxOnly) {
    issues.push({ code: "syntax-index", message: "Built-in Index source relationships are syntax-derived, may be ambiguous, and include inactive preprocessor branches. Macro expansion and semantic Type Hierarchy are not available." });
    if (inputs.sourceIndexSkipped) issues.push({ code: "source-index-partial", message: `${inputs.sourceIndexSkipped} files were skipped by the source index; check skip reasons, size budgets and source encoding settings.` });
    if (inputs.sourceIndexCacheWarning) issues.push({ code: "source-index-cache", message: inputs.sourceIndexCacheWarning });
    if (inputs.sourceIndexUpdating) issues.push({ code: "source-index-updating", message: "The source index is updating in the background. Queries may use the last committed index." });
    if (inputs.sourceIndexUpdateError) issues.push({ code: "source-index-update-failed", message: "The source index update failed. The last committed index remains available; use Refresh to retry." });
  }
  const unavailable = ["stopped", "locating", "starting", "restarting", "failed"]
    .includes(inputs.clangdState);
  if (unavailable) {
    issues.push({
      code: "clangd-not-ready",
      message: `${inputs.engineLabel ?? "clangd"} is ${inputs.clangdState}; navigation results may be unavailable`,
    });
  }
  if (inputs.indexStatus === "indexing") {
    issues.push({
      code: "indexing",
      message: `Background indexing is in progress${
        inputs.indexPercentage === undefined
          ? ""
          : ` (${Math.round(inputs.indexPercentage)}%)`
      }; workspace results may be incomplete`,
    });
  }
  if (!inputs.syntaxOnly && !inputs.hasCompilationDatabase) {
    issues.push({
      code: "no-compilation-database",
      message:
        "No compilation database; fallback flags may reduce result accuracy",
    });
  } else if (!inputs.syntaxOnly && inputs.currentSourceFile && !inputs.hasCompileCommand) {
    issues.push({
      code: "no-compile-command",
      message:
        "The current source file has no compile command; results may ignore project flags",
    });
  }
  if (inputs.missingIncludes > 0) {
    issues.push({
      code: "missing-includes",
      message: `${inputs.missingIncludes} missing include diagnostic${
        inputs.missingIncludes === 1 ? "" : "s"
      } may affect analysis`,
    });
  }
  return {
    level: unavailable ? "unavailable" : issues.length > 0 ? "limited" : "reliable",
    ...(unavailable && inputs.clangdState !== "failed"
      ? { activity: inputs.clangdState === "restarting" ? "restarting" as const : "starting" as const }
      : {}),
    issues,
  };
}
