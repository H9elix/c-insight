import * as vscode from "vscode";
import type { AnalysisService } from "../analysis/analysisService";
import type { ProjectDiagnostics } from "../diagnostics/projectDiagnostics";
import { builtinReliability } from "../diagnostics/analysisReliability";
import { statusProblems } from "../diagnostics/reliabilityStatusPresentation";
import { COMMANDS } from "../ids";

export interface SetupContext {
  analysis: AnalysisService;
  diagnostics: ProjectDiagnostics;
  output: vscode.OutputChannel;
}

interface Action extends vscode.QuickPickItem {
  run?: () => unknown;
}

function action(icon: string, label: string, run: () => unknown, detail?: string): Action {
  return { label: `$(${icon}) ${label}`, run, detail };
}

function command(icon: string, label: string, id: string, ...args: unknown[]): Action {
  return action(icon, label, () => vscode.commands.executeCommand(id, ...args));
}

function settings(label: string, setting: string): Action {
  return command("settings-gear", label, "workbench.action.openSettings", setting);
}

function setupRows({ analysis, diagnostics, output }: SetupContext): Action[] {
  const rows: Action[] = [];
  const seen = new Set<string>();
  function group(label: string, ...actions: Action[]): void {
    const items = actions.filter(item => {
      if (seen.has(item.label)) return false;
      seen.add(item.label);
      return true;
    });
    if (items.length) rows.push({ label, kind: vscode.QuickPickItemKind.Separator }, ...items);
  }

  const source = analysis.sourceIndexStatus;
  if (source?.needsConsent) {
    group(vscode.l10n.t("Built-in Index"),
      command("database", vscode.l10n.t("Build Index"), COMMANDS.BUILTIN_UPDATE_INDEX));
  } else if (!analysis.awaitingEngine) {
    const health = source ? builtinReliability(source, "Built-in Index") : diagnostics.currentReliability;
    const problems = statusProblems(health);
    if (!problems.length && health.level !== "unavailable") return [];
    const log = action("output", vscode.l10n.t("Show C Insight Log"), () => output.show(true));
    const reload = command("refresh", vscode.l10n.t("Reload Window"), "workbench.action.reloadWindow");
    if (source) {
      const update = command("refresh", vscode.l10n.t("Retry Index Update"), COMMANDS.BUILTIN_UPDATE_INDEX);
      const options = settings(vscode.l10n.t("Check Built-in Index Settings"), "cInsight.builtin");
      if (source.workerFailed || (source.state === "failed" && !source.updateError)) {
        group(vscode.l10n.t("The Built-in Index is unavailable."), reload, options, log);
      } else if (source.updateError) {
        group(source.available ? vscode.l10n.t("Index update failed") : vscode.l10n.t("Index build failed"),
          update, command("sync", vscode.l10n.t("Rebuild Built-in Index…"), COMMANDS.BUILTIN_REBUILD_INDEX), options, log);
      }
      if (source.cacheWarning) {
        group(vscode.l10n.t("Index cache unavailable"),
          action("info", vscode.l10n.t("Show Cache Details"), () => vscode.window.showInformationMessage(
            source.cacheWarning!, { modal: true, detail: source.cacheFile })), update, log);
      }
    }
  }

  group(vscode.l10n.t("Common Actions"),
    command("arrow-swap", analysis.awaitingEngine ? vscode.l10n.t("Select Analysis Engine…") : vscode.l10n.t("Switch Analysis Engine…"), COMMANDS.SELECT_ENGINE),
    command("pulse", vscode.l10n.t("Open Project Diagnostics"), COMMANDS.OPEN_PROJECT_DIAGNOSTICS),
    command("book", vscode.l10n.t("Getting Started"), COMMANDS.GETTING_STARTED));
  return rows;
}

export async function showProjectSetup(context: SetupContext): Promise<void> {
  const rows = setupRows(context);
  if (!rows.length) {
    await vscode.commands.executeCommand(COMMANDS.OPEN_PROJECT_DIAGNOSTICS);
    return;
  }
  const selected = await vscode.window.showQuickPick(rows, {
    title: context.analysis.setup?.message ?? vscode.l10n.t("C Insight: Resolve Analysis Issues"),
    matchOnDetail: true,
  });
  if (!selected?.run) return;
  try {
    await selected.run();
  } catch (error) {
    if (error instanceof vscode.CancellationError) return;
    void vscode.window.showErrorMessage(vscode.l10n.t("C Insight could not complete this action: {error}", { error: String(error) }));
  }
}
