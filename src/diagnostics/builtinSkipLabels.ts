import * as vscode from "vscode";
import { showIndexActivity } from "../builtin/indexProgress";
import { activeCount, ignoredCount, type BuiltinIndexStats, type BuiltinSkipReason } from "../builtin/model";

export const reasons: BuiltinSkipReason[] = ["budget", "size", "encoding", "read", "parse", "binary"];

export function skipSummary(stats: BuiltinIndexStats): string {
  const parts = reasons.filter(reason => activeCount(stats, reason))
    .map(reason => reasonLabel(reason) + ": " + activeCount(stats, reason));
  if (ignoredCount(stats)) parts.push(vscode.l10n.t("Ignored warnings") + ": " + ignoredCount(stats));
  return parts.join(" · ");
}

export function reasonLabel(reason: BuiltinSkipReason): string {
  switch (reason) {
    case "size": return vscode.l10n.t("File exceeds the size limit");
    case "budget": return vscode.l10n.t("Model does not fit the index budget");
    case "encoding": return vscode.l10n.t("Cannot decode source text");
    case "read": return vscode.l10n.t("Cannot read file");
    case "parse": return vscode.l10n.t("Cannot parse source");
    case "binary": return vscode.l10n.t("Binary file");
  }
}

export function advice(reason: BuiltinSkipReason): string {
  switch (reason) {
    case "size": return vscode.l10n.t("Raise the file size limit or exclude generated files.");
    case "budget": return vscode.l10n.t("Increase the index budget or exclude unneeded sources.");
    case "encoding": return vscode.l10n.t("Set the index encoding for this file, or enable GB18030 fallback for mixed UTF-8 and GBK sources.");
    case "read": return vscode.l10n.t("Check that the file exists, is readable and is accessible on the extension host, then retry.");
    case "parse": return vscode.l10n.t("Check the source format and C Insight log, then retry.");
    case "binary": return vscode.l10n.t("Check whether this is a text source. Exclude binary data or restore the source and retry.");
  }
}

export function byteSize(value: number): string {
  if (value < 1024) return `${value} B`;
  return value < 1048576 ? `${(value / 1024).toFixed(2)} KiB` : `${(value / 1048576).toFixed(2)} MiB`;
}

export function modelUsage(stats: BuiltinIndexStats): { usage: string; details: string[] } | undefined {
  const configured = stats.configuredBudget;
  const progress = stats.progress && showIndexActivity(stats.progress) && stats.state !== "failed" ? stats.progress : undefined;
  const draft = progress?.files?.budget;
  // A full pass accounts for each accepted model from zero, including cache hits.
  // Incremental passes start with the previous index minus deleted files.
  const maximum = draft?.maximumBytes ?? (progress && configured?.bytes) ?? stats.maximumBytes;
  if (!maximum) return undefined;
  const used = draft?.modelBytes ?? (progress && progress.operation !== "incremental" ? 0 : stats.modelBytes ?? 0);
  const usage = vscode.l10n.t("{used} / {total} ({percent}%) · {remaining} remaining", {
    used: byteSize(used), total: byteSize(maximum), percent: Math.floor(100 * used / maximum),
    remaining: byteSize(Math.max(0, maximum - used)),
  }) + (progress ? " · " + vscode.l10n.t("Current pass, not yet committed") : "");
  if (!configured) return { usage, details: [] };
  const source = configured.source === "workspace" ? vscode.l10n.t("Workspace")
    : configured.source === "user" ? (vscode.env.remoteName ? vscode.l10n.t("User / Remote") : vscode.l10n.t("User"))
    : vscode.l10n.t("Default");
  const lines = [vscode.l10n.t("Budget source: {source}", { source })];
  if (configured.bytes !== maximum) {
    const size = byteSize(configured.bytes);
    lines.unshift(stats.updateError || stats.state === "failed"
      ? vscode.l10n.t("Configured budget: {size} (update failed)", { size })
      : vscode.l10n.t("Configured budget: {size} (pending index update)", { size }));
  }
  return { usage, details: lines };
}
