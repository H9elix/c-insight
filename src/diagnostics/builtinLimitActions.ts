import * as vscode from "vscode";
import type { AnalysisBackend } from "../builtin/builtinService";
import { indexScopeId } from "../builtin/indexConsent";
import { saveGuidedSetting } from "../configuration/guidedSetting";
import type { BuiltinIndexStats, BuiltinSkippedFile } from "../builtin/model";
import { MiB, suggestedBudgetMiB, workspaceMaxMiB, type SizeSetting } from "../builtin/resourceLimits";

type Service = NonNullable<AnalysisBackend["indexDiagnostics"]>;
export interface FileOption extends vscode.QuickPickItem { run(): unknown }

function current(scope: string | undefined, service: Service, revision: number | undefined): boolean {
  return Boolean(scope && scope === indexScopeId() && service.status.available && service.status.skipRevision === revision &&
    vscode.workspace.getConfiguration("cInsight").get("engine") === "builtin");
}

export function budgetAdvice(stats: BuiltinIndexStats): string {
  const estimate = suggestedBudgetMiB(stats.modelBytes ?? 0, stats.budgetSkippedBytes ?? 0);
  if (!estimate) return "";
  const size = Math.ceil((stats.budgetSkippedBytes ?? 0) / MiB);
  const summary = vscode.l10n.t("Omitted models: {size} MiB (rounded up). Estimated budget with headroom: {estimate} MiB.", { size, estimate });
  return estimate > workspaceMaxMiB.maximumIndexSize
    ? summary + " " + vscode.l10n.t("Above the 1024 MiB limit. Exclude unneeded sources to reduce memory use.")
    : summary;
}

export function impact(): string {
  return vscode.l10n.t("C Insight will update this workspace's index. Larger models may increase memory use, cache size and indexing time.");
}

export function increaseLimit(service: Service, setting: SizeSetting, suggested?: number): FileOption | undefined {
  const stats = service.status;
  const budget = setting === "maximumIndexSize";
  const previous = (budget ? stats.maximumBytes : stats.maximumFileSize);
  if (!previous) return;
  const old = previous / MiB, max = workspaceMaxMiB[setting];
  if (old >= max) return;
  const scope = indexScopeId();
  const label = budget ? vscode.l10n.t("Increase Index Budget…") : vscode.l10n.t("Increase File Size Limit…");
  const estimate = budget ? suggestedBudgetMiB(stats.modelBytes ?? 0, stats.budgetSkippedBytes ?? 0) : suggested;
  const detail = budget ? budgetAdvice(stats) : vscode.l10n.t("Applies to all indexed files in this workspace.");
  return { label, detail, async run() {
    const minimum = old + 1;
    const range = vscode.l10n.t("Enter an integer from {min} to {max} MiB.", { min: minimum, max });
    const input = await vscode.window.showInputBox({
      title: label + ` · ${old} MiB`, prompt: detail + " " + range,
      value: String(Math.min(max, Math.max(minimum, estimate ?? minimum))),
      validateInput: text => /^\d+$/.test(text) && Number(text) >= minimum && Number(text) <= max ? undefined : range,
    });
    if (!input || !scope || !current(scope, service, stats.skipRevision)) return;
    const value = Number(input);
    if (!Number.isInteger(value) || value < minimum || value > max) return;
    if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Requires workspace trust"));
    const result = await saveGuidedSetting({
      key: "cInsight.builtin." + setting, value, unit: "MiB",
      impact: vscode.l10n.t("A new limit updates the index and may increase memory use, cache size and indexing time."),
      valid: () => vscode.workspace.isTrusted && current(scope, service, stats.skipRevision),
    });
    if (result?.effective && scope === indexScopeId()) await service.whenIdle();
  } };
}

export function fileException(service: Service, file: BuiltinSkippedFile): FileOption {
  const scope = indexScopeId(), revision = service.status.skipRevision;
  const limit = Math.ceil(file.size! / MiB);
  const label = vscode.l10n.t("Allow This File up to {size} MiB…", { size: limit });
  const detail = vscode.l10n.t("Only this path. The total budget still applies. A very large file can exhaust memory or stop the index worker.");
  return { label, detail, async run() {
    const uri = vscode.Uri.parse(file.uri);
    if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Requires workspace trust"));
    const apply = vscode.l10n.t("Apply and Update Index");
    const message = [uri.fsPath, detail, impact()].join("\n");
    if (await vscode.window.showWarningMessage(label, { modal: true, detail: message }, apply) !== apply) return;
    if (!current(scope, service, revision) || !vscode.workspace.getWorkspaceFolder(uri)) return;
    await service.setFileLimit(file.uri, limit * MiB);
  } };
}
