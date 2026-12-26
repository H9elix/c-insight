import * as vscode from "vscode";
import { filePercentage, showIndexActivity, type BuiltinProgress, type BuiltinTimings } from "../builtin/indexProgress";
import { builtinWaitingState, type BuiltinIndexStats } from "../builtin/model";
import { builtinReliability, type ReliabilityIssue } from "./analysisReliability";
import { reliabilityStatusPresentation } from "./reliabilityStatusPresentation";
import { modelUsage, skipSummary } from "./builtinSkipLabels";

export function indexDuration(ms: number, live = false): string {
  if (!live && ms < 1000) return `${ms} ms`;
  const seconds = Math.floor(ms / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return live ? clock : `${clock}.${String(ms % 1000).padStart(3, "0")}`;
}

function localTimestamp(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return day + " " + [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":");
}

export function timingLines(timings?: BuiltinTimings): string[] {
  if (!timings) return [];
  const lines: string[] = [];
  if (timings.build) {
    const completed = localTimestamp(timings.build.completedAt);
    const duration = indexDuration(timings.build.elapsedMs);
    lines.push(timings.build.operation === "rebuild"
      ? vscode.l10n.t("Last index rebuild: {completed} (duration: {duration})", { completed, duration })
      : vscode.l10n.t("Last index build: {completed} (duration: {duration})", { completed, duration }));
  }
  if (timings.checkMs !== undefined) lines.push(vscode.l10n.t("Last full index check: {time}", { time: indexDuration(timings.checkMs) }));
  if (timings.incrementalMs !== undefined) lines.push(vscode.l10n.t("Last incremental update: {time}", { time: indexDuration(timings.incrementalMs) }));
  return lines;
}

function builtinMessage(issue: ReliabilityIssue, source: BuiltinIndexStats): string {
  switch (issue.code) {
    case "source-index-update-failed":
      return source.available
        ? vscode.l10n.t("Index update failed. The previous index remains available. Refresh to retry.")
        : vscode.l10n.t("Indexing failed. Refresh to retry.");
    case "clangd-not-ready":
      return vscode.l10n.t("The Built-in Index is unavailable.");
    default:
      return issue.message;
  }
}

export function waitingLabel(waiting: "load" | "update"): string {
  return waiting === "load" ? vscode.l10n.t("Pending load") : vscode.l10n.t("Pending update");
}

export function heapLabel(heap: NonNullable<BuiltinIndexStats["heap"]>): string {
  return vscode.l10n.t("Query heap at last sample: {used} / {limit} MiB", {
    used: Math.round(heap.used / 1048576), limit: Math.round(heap.limit / 1048576),
  });
}

export function builtinStatusPresentation(source: BuiltinIndexStats) {
  const label = vscode.l10n.t("Built-in Index");
  // Diagnostics are debounced. Use the current batch for both health and progress.
  const reliability = builtinReliability(vscode.l10n, source);
  reliability.issues = reliability.issues.filter(issue =>
    issue.code !== "indexing" && issue.code !== "source-index-updating");
  const current = source.progress;
  const waiting = builtinWaitingState(source);
  const active = current && (!source.available || showIndexActivity(current)) && reliability.level !== "unavailable"
    ? progressPresentation(current, Boolean(source.available)) : undefined;
  const presentation = reliabilityStatusPresentation(vscode.l10n, reliability, undefined, (problems, notes) => {
    const timings = timingLines(source.timings);
    const header = source.timings?.build ? `${label} · ${timings.shift()}` : label;
    const lines = [header];
    if (waiting) lines.push(waiting === "load"
      ? vscode.l10n.t("The index has not loaded yet. It will be checked on demand.")
      : vscode.l10n.t("The index must be updated before it can be queried."));
    if (active) lines.push(active.title, ...active.details);
    lines.push(...timings);
    const budget = modelUsage(source);
    if (budget) lines.push(vscode.l10n.t("Index model budget") + ": " + budget.usage, ...budget.details);
    if (source.heap) lines.push(heapLabel(source.heap));
    if (source.available && source.skipped && source.skipReasons) lines.push(skipSummary(source));
    const bullet = (issue: ReliabilityIssue) => `• ${builtinMessage(issue, source)}`;
    if (problems.length) lines.push("", ...problems.map(bullet));
    else if (!active && source.available) lines.push("", vscode.l10n.t("C Insight analysis is ready."));
    if (notes.length) lines.push("", vscode.l10n.t("Notes:"), ...notes.map(bullet));
    return lines.join("\n");
  });
  if (active) {
    presentation.text = `$(sync~spin) C Insight: ${active.status}`;
    presentation.indexing = true;
  } else if (waiting && presentation.severity === "normal") {
    presentation.text = `$(clock) C Insight: ${waitingLabel(waiting)}`;
  }
  return presentation;
}

function phaseLabel(progress: BuiltinProgress): string {
  switch (progress.phase) {
    case "loading": return vscode.l10n.t("Loading index");
    case "scanning": return vscode.l10n.t("Scanning files");
    case "retrying": return vscode.l10n.t("Rechecking skipped files");
    case "organizing": return vscode.l10n.t("Organizing index");
    case "files":
      if (progress.operation === "rebuild") return vscode.l10n.t("Rebuilding index");
      if (progress.operation === "build") return vscode.l10n.t("Building index");
      return vscode.l10n.t("Updating index");
  }
}

export function progressPresentation(progress: BuiltinProgress, available: boolean) {
  const percentage = filePercentage(progress);
  const time = indexDuration(progress.elapsedMs, true);
  const phase = phaseLabel(progress);
  const percent = percentage === undefined ? "" : ` ${percentage}%`;
  const status = percentage === undefined ? `Indexing · ${phase}` : `Indexing${percent}`;
  const title = `${phase}${percent} · ${time}`;
  const files = progress.files;
  const details: string[] = [];
  if (files) {
    const count = files.total === undefined ? String(files.completed) : `${files.completed} / ${files.total}`;
    details.push(vscode.l10n.t("Files processed: {count}", { count }),
      vscode.l10n.t("Parsed: {parsed} · Reused: {reused} · Skipped: {skipped}", {
        parsed: files.parsed, reused: files.reused, skipped: files.skipped,
      }));
  }
  details.push(available
    ? vscode.l10n.t("Queries can use the previous index. Results may be out of date.")
    : vscode.l10n.t("Waiting for a queryable index."));
  return { status, title, details };
}
