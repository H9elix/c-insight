import * as vscode from "vscode";
import type { AnalysisService } from "../analysis/analysisService";
import { COMMANDS } from "../ids";
import type { RegisterCommand } from "./commandRegistrar";

export function registerBuiltinIndexCommands(register: RegisterCommand, analysis: AnalysisService): void {
  const tasks = new Map<boolean, Promise<boolean>>();
  let rebuilding = false;
  const run = (rebuild: boolean): Promise<boolean> => {
    const existing = tasks.get(rebuild) ?? (!rebuild && rebuilding ? tasks.get(true) : undefined);
    if (existing) return existing;
    const task = perform(rebuild).finally(() => { if (tasks.get(rebuild) === task) tasks.delete(rebuild); });
    tasks.set(rebuild, task);
    return task;
  };
  const perform = async (rebuild: boolean): Promise<boolean> => {
    if (analysis.analysisEngine !== "tree-sitter") {
      void vscode.window.showInformationMessage(vscode.l10n.t("This command requires the running Tree-sitter engine. Select it and Reload Window."));
      return false;
    }
    if (!vscode.workspace.workspaceFolders?.length) {
      void vscode.window.showInformationMessage(vscode.l10n.t("Open a folder or workspace before updating the Tree-sitter index."));
      return false;
    }
    if (rebuild) {
      const confirm = vscode.l10n.t("Rebuild Index");
      const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Reparse all included C/C++ files and rebuild the Tree-sitter index?"), {
        modal: true,
        detail: vscode.l10n.t("This may take time. Source files are not modified, and the previous index remains available until the new index is committed."),
      }, confirm);
      if (answer !== confirm) return false;
    }
    rebuilding ||= rebuild;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: false,
        title: rebuild ? vscode.l10n.t("Rebuilding the Tree-sitter index…") : vscode.l10n.t("Updating the Tree-sitter index…") },
      () => rebuild ? analysis.rebuildSourceIndex() : analysis.refreshSourceIndex());
      const stats = analysis.sourceIndexStatus;
      const messages = [vscode.l10n.t("Tree-sitter index is queryable: {files} files, {parsed} parsed, {reused} reused. Current results were retained.", {
        files: stats?.files ?? 0, parsed: stats?.parsed ?? 0, reused: stats?.reused ?? 0,
      })];
      if (stats?.skipped) messages.push(vscode.l10n.t("{count} files were skipped; see Project Diagnostics.", { count: stats.skipped }));
      const memoryOnly = stats?.cacheMode === "memory" || Boolean(stats?.cacheWarning);
      messages.push(memoryOnly
        ? vscode.l10n.t("The index is available in memory; see Project Diagnostics for cache storage details.")
        : vscode.l10n.t("Disk snapshot saving continues in the background when needed."));
      if (stats?.skipped || memoryOnly) void vscode.window.showWarningMessage(messages.join(" "));
      else void vscode.window.showInformationMessage(messages.join(" "));
      return true;
    } catch (error) {
      const reload = vscode.l10n.t("Reload Window");
      void vscode.window.showErrorMessage(vscode.l10n.t("Tree-sitter index maintenance failed. {error}", { error: String(error) }),
        ...(analysis.sourceIndexStatus?.state === "failed" ? [reload] : [])).then(choice => {
        if (choice === reload) void vscode.commands.executeCommand("workbench.action.reloadWindow");
      });
      return false;
    } finally { if (rebuild) rebuilding = false; }
  };
  register(COMMANDS.BUILTIN_UPDATE_INDEX, () => run(false));
  register(COMMANDS.BUILTIN_REBUILD_INDEX, () => run(true));
}
