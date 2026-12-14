import * as vscode from "vscode";
import { filePercentage, type BuiltinProgress, type BuiltinTimings } from "../builtin/indexProgress";

export function indexDuration(ms: number, live = false): string {
  if (!live && ms < 1000) return `${ms} ms`;
  const seconds = Math.floor(ms / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return live ? clock : `${clock}.${String(ms % 1000).padStart(3, "0")}`;
}

export function timingLines(timings?: BuiltinTimings): string[] {
  if (!timings) return [];
  const lines: string[] = [];
  if (timings.build) {
    const time = indexDuration(timings.build.elapsedMs);
    lines.push(timings.build.operation === "rebuild"
      ? vscode.l10n.t("Last index rebuild: {time}", { time })
      : vscode.l10n.t("Last index build: {time}", { time }));
  }
  if (timings.checkMs !== undefined) lines.push(vscode.l10n.t("Last full index check: {time}", { time: indexDuration(timings.checkMs) }));
  if (timings.incrementalMs !== undefined) lines.push(vscode.l10n.t("Last incremental update: {time}", { time: indexDuration(timings.incrementalMs) }));
  return lines;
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
