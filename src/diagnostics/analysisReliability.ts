import type { l10n } from "vscode";
import { actionableSkips, type BuiltinIndexStats } from "../builtin/model";
import { CACHE_WARNINGS } from "../builtin/cachePolicy";

type Messages = Pick<typeof l10n, "t">;

export type ReliabilityLevel = "reliable" | "limited" | "unavailable";

export type ReliabilityIssueCode =
  | "clangd-not-ready"
  | "indexing"
  | "no-compilation-database"
  | "database-restart-pending"
  | "no-compile-command"
  | "missing-includes"
  | "syntax-index"
  | "source-index-partial"
  | "source-index-protection"
  | "source-index-cache"
  | "source-index-updating"
  | "source-index-update-failed"
  | "macro-encoding";

export interface ReliabilityIssue {
  code: ReliabilityIssueCode;
  actionable?: boolean;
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
        issue.actionable === right.issues[index].actionable &&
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
  sourceIndexProtection?: string;
  sourceIndexActionable?: number;
  sourceIndexCacheWarning?: string;
  sourceIndexUpdating?: boolean;
  sourceIndexUpdateError?: boolean;
  macroEncodingIssue?: string;
}

export function cacheWarningMessage(l10n: Messages, warning: string): string {
  switch (warning) {
    case CACHE_WARNINGS.noFolder: return l10n.t("No writable local project folder is available; the source index is kept in memory only.");
    case CACHE_WARNINGS.inaccessible: return l10n.t("Project cache directory is not accessible; the source index is kept in memory only.");
    case CACHE_WARNINGS.saveFailed: return l10n.t("Project cache could not be saved; the source index is kept in memory only.");
    default: return warning;
  }
}

export function protectionMessage(l10n: Messages, protection: NonNullable<BuiltinIndexStats["protection"]>): string {
  if (protection.kind === "token") return l10n.t("Simplified semantic coloring for {count} costly symbols.", { count: protection.skipped ?? 0 });
  if (protection.kind === "work") return l10n.t("Stopped a costly query. Try a narrower search or exclude unrelated sources.");
  if (protection.operation === "save") return l10n.t("Low query heap space. Snapshot saving stopped. Retry the index update later.");
  return l10n.t("Low index worker heap space. The operation stopped. Consider excluding unrelated sources.");
}

export function builtinReliability(l10n: Messages, source: BuiltinIndexStats): AnalysisReliability {
  return evaluateReliability(l10n, {
    clangdState: source.workerFailed || (!source.available && source.updateError) ? "failed" : source.state,
    engineLabel: l10n.t("Built-in Index"), syntaxOnly: true,
    indexStatus: source.progress ? "indexing" : "idle",
    sourceIndexSkipped: source.available ? source.skipped : 0,
    sourceIndexProtection: !source.workerFailed && source.protection ? protectionMessage(l10n, source.protection) : undefined,
    sourceIndexActionable: actionableSkips(source),
    sourceIndexCacheWarning: source.cacheWarning && cacheWarningMessage(l10n, source.cacheWarning),
    sourceIndexUpdating: Boolean(source.available && source.updating && !source.updateError),
    sourceIndexUpdateError: Boolean(source.available && source.updateError),
    hasCompilationDatabase: false, currentSourceFile: false, hasCompileCommand: false, missingIncludes: 0,
  });
}

export function evaluateReliability(
  l10n: Messages,
  inputs: ReliabilityInputs,
): AnalysisReliability {
  const issues: ReliabilityIssue[] = [];
  if (inputs.macroEncodingIssue) issues.push({ code: "macro-encoding", message: inputs.macroEncodingIssue });
  if (inputs.syntaxOnly) {
    issues.push({ code: "syntax-index", message: l10n.t("Syntax-based results may include inactive branches. Macro expansion and semantic Type Hierarchy are not available.") });
    if (inputs.sourceIndexSkipped) issues.push({ code: "source-index-partial", actionable: inputs.sourceIndexActionable !== 0,
      message: l10n.t("{count} files were skipped; see Project Diagnostics.", { count: inputs.sourceIndexSkipped }) });
    if (inputs.sourceIndexCacheWarning) issues.push({ code: "source-index-cache", message: inputs.sourceIndexCacheWarning });
    if (inputs.sourceIndexProtection) issues.push({ code: "source-index-protection", message: inputs.sourceIndexProtection });
    if (inputs.sourceIndexUpdating) issues.push({ code: "source-index-updating", message: l10n.t("The source index is updating in the background. Queries may use the last committed index.") });
    if (inputs.sourceIndexUpdateError) issues.push({ code: "source-index-update-failed", message: l10n.t("Index update failed. The previous index remains available. Refresh to retry.") });
  }
  const unavailable = ["stopped", "locating", "starting", "restarting", "failed"]
    .includes(inputs.clangdState);
  if (unavailable) {
    const engine = inputs.engineLabel ?? "clangd";
    issues.push({
      code: "clangd-not-ready",
      message: inputs.clangdState === "failed" ? l10n.t("{engine} failed to start.", { engine })
        : inputs.clangdState === "restarting" ? l10n.t("Restarting {engine}…", { engine })
        : l10n.t("Starting {engine}…", { engine }),
    });
  }
  if (inputs.indexStatus === "indexing") {
    issues.push({
      code: "indexing",
      message: inputs.indexPercentage === undefined
        ? l10n.t("Background indexing is in progress; workspace results may be incomplete.")
        : l10n.t("Background indexing is in progress ({percent}%); workspace results may be incomplete.", { percent: Math.round(inputs.indexPercentage) }),
    });
  }
  if (!inputs.syntaxOnly && !inputs.hasCompilationDatabase) {
    issues.push({
      code: "no-compilation-database",
      message:
        l10n.t("No compilation database; fallback flags may reduce result accuracy"),
    });
  } else if (!inputs.syntaxOnly && inputs.currentSourceFile && !inputs.hasCompileCommand) {
    issues.push({
      code: "no-compile-command",
      message:
        l10n.t("The current source file has no compile command; results may ignore project flags"),
    });
  }
  if (inputs.missingIncludes > 0) {
    issues.push({
      code: "missing-includes",
      message: inputs.missingIncludes === 1 ? l10n.t("1 missing include diagnostic may affect analysis")
        : l10n.t("{count} missing include diagnostics may affect analysis", { count: inputs.missingIncludes }),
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
