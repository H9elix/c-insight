import type { InsightLogger } from "../diagnostics/logger";
import * as vscode from "vscode";
import type { AnalysisService } from "../analysis/analysisService";
import { microsoftProviderStatus } from "../analysis/microsoftProviderStatus";
import { LLVM_CLANGD_EXTENSION_ID, MICROSOFT_CPP_EXTENSION_ID } from "../analysis/providerConflictModel";
import type { ClangdManager } from "../clangd/clangdManager";
import type { DatabaseRestartController } from "../clangd/databaseRestartController";
import { enableMacroFallback, MACRO_ENCODING_SETTING } from "../clangd/macroEncodingNotice";
import { setAnalysisPath } from "./analysisPaths";
import type { ProjectDiagnostics } from "../diagnostics/projectDiagnostics";
import { builtinReliability, cacheWarningMessage, protectionMessage } from "../diagnostics/analysisReliability";
import { statusProblems } from "../diagnostics/reliabilityStatusPresentation";
import { COMMANDS } from "../ids";
import { actionableSkips, activeCount, builtinWaitingState } from "../builtin/model";
import { indexScopeId } from "../builtin/indexConsent";
import { waitingLabel } from "../diagnostics/builtinProgressPresentation";
import { reviewEncodingFailures, reviewFileSizeLimit, SKIPS_ID } from "../diagnostics/builtinFileDiagnostics";
import { budgetAdvice, reviewIndexBudget } from "../diagnostics/builtinLimitActions";

export interface SetupContext {
  databaseRestarts?: DatabaseRestartController;
  analysis: AnalysisService;
  manager: ClangdManager;
  disableLlvm(): Promise<void>;
  diagnostics: ProjectDiagnostics;
  output: InsightLogger;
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

type Group = (label: string, ...items: Action[]) => void;

function clangdActions(manager: ClangdManager, group: Group, log: Action): void {
  if (!vscode.workspace.isTrusted || manager.failureReason === "trust") {
    group(vscode.l10n.t("Requires workspace trust"),
      command("shield", vscode.l10n.t("Manage Workspace Trust"), "workbench.trust.manage"), log);
    return;
  }
  const paths = [action("file-symlink-file", vscode.l10n.t("Set clangd Executable Path…"), () => setAnalysisPath("clangd.path"))];
  if (vscode.workspace.getConfiguration("cInsight").get<string>("clangd.path")) {
    paths.push(action("search", vscode.l10n.t("Find clangd Automatically"), () => setAnalysisPath("clangd.path", true)));
  }
  const retry = command("refresh", vscode.l10n.t("Restart clangd"), COMMANDS.RESTART_CLANGD);
  if (manager.failureReason === "location") {
    group(vscode.l10n.t("No usable clangd executable found"), ...paths, retry, log);
  } else {
    group(manager.failureReason === "crash" ? vscode.l10n.t("clangd stopped unexpectedly") : vscode.l10n.t("clangd failed to start"),
      retry, command("output", vscode.l10n.t("Show clangd Log"), COMMANDS.DIAGNOSTICS_SHOW_CLANGD_LOG),
      settings(vscode.l10n.t("Check clangd Arguments"), "cInsight.clangd.arguments"), ...paths, log);
  }
}

function microsoftActions(context: SetupContext, group: Group, reload: Action, log: Action): void {
  const status = microsoftProviderStatus(vscode.window.activeTextEditor?.document.uri);
  const extension = command("extensions", vscode.l10n.t("Open Microsoft C/C++ Extension"),
    "extension.open", MICROSOFT_CPP_EXTENSION_ID);
  const options = settings(vscode.l10n.t("Check IntelliSense Settings"), "C_Cpp.intelliSenseEngine");
  if (!status.extensionInstalled) {
    group(vscode.l10n.t("Microsoft C/C++ is not installed in this extension host."), extension, reload);
  } else if (status.state === "ambiguous") {
    const disable = action("debug-disconnect", vscode.l10n.t("Disable LLVM clangd for This Workspace"), context.disableLlvm);
    group(vscode.l10n.t("Provider conflict"),
      ...(status.conflicts.includes(LLVM_CLANGD_EXTENSION_ID) && vscode.workspace.workspaceFolders?.length ? [disable] : []),
      command("settings-gear", vscode.l10n.t("Open Workspace Settings"), "workbench.action.openWorkspaceSettingsFile"), reload);
  } else if (status.state !== "verified") {
    group(vscode.l10n.t("Microsoft IntelliSense is not enabled"), options, reload);
  } else {
    group(vscode.l10n.t("Microsoft C/C++ is unavailable"), reload, extension, options, log);
  }
}

function selectDatabase(): Action {
  return command("database", vscode.l10n.t("Set compile_commands.json Path…"), COMMANDS.DIAGNOSTICS_SELECT_COMPILATION_DATABASE);
}

function databaseActions(diagnostics: ProjectDiagnostics, group: Group, missingEntry: boolean): void {
  const database = diagnostics.currentDatabase;
  const actions: Action[] = [];
  if (database?.path) {
    actions.push(command("go-to-file", vscode.l10n.t("Open compile_commands.json"), "vscode.open", vscode.Uri.file(database.path)));
  }
  actions.push(selectDatabase());
  if (vscode.workspace.getConfiguration("cInsight").get<string>("compileCommandsDir")) {
    actions.push(command("search", vscode.l10n.t("Use Automatic Database Detection"), COMMANDS.DIAGNOSTICS_CLEAR_COMPILATION_DATABASE));
  } else {
    actions.push(action("search", vscode.l10n.t("Search Again for compile_commands.json"), async () => {
      diagnostics.invalidateCompilationDatabase();
      await diagnostics.refresh();
      const found = diagnostics.currentDatabase;
      if (found?.path && !found.error) {
        await vscode.commands.executeCommand(COMMANDS.RESTART_CLANGD);
      } else {
        void vscode.window.showWarningMessage(found?.error ? vscode.l10n.t("Cannot read compile_commands.json") : vscode.l10n.t("No compile_commands.json found."));
      }
    }));
  }
  actions.push(action("book", vscode.l10n.t("How to Configure a Compilation Database"), () =>
    vscode.window.showInformationMessage(vscode.l10n.t("Generate compile_commands.json for your actual build target. With CMake, configure with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON. Check that the current source file has a matching entry, then select the generated file."), { modal: true })));
  group(missingEntry ? vscode.l10n.t("No compile command for this source file") :
    database?.error ? vscode.l10n.t("Cannot read compile_commands.json") : vscode.l10n.t("No compile_commands.json found."), ...actions);
}

function macroActions(diagnostics: ProjectDiagnostics, group: Group): void {
  const document = vscode.window.activeTextEditor?.document;
  const actions: Action[] = [];
  if (document && document.uri.fsPath === diagnostics.currentSource) {
    const uri = document.uri;
    if (vscode.workspace.getConfiguration("cInsight.clangd", uri).get<boolean>("macroEncodingFallback")) {
      actions.push(action("refresh", document.isDirty ? vscode.l10n.t("Save and Retry") : vscode.l10n.t("Retry Query"), async () => {
        if (document.isDirty && !await document.save()) return;
        if (vscode.window.activeTextEditor?.document === document) await vscode.commands.executeCommand(COMMANDS.REFRESH);
      }));
    } else if (vscode.workspace.getWorkspaceFolder(uri)) {
      actions.push(action("check", vscode.l10n.t("Enable Macro Encoding Fallback…"),
        () => enableMacroFallback(uri), vscode.l10n.t("Extra compatibility queries may affect performance.")));
    }
  }
  group(vscode.l10n.t("Macro encoding mismatch"), ...actions, settings(vscode.l10n.t("Open Settings"), MACRO_ENCODING_SETTING));
}

function setupRows(context: SetupContext): Action[] {
  const { analysis, diagnostics, output } = context;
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
      command("database", source.needsRebuild ? vscode.l10n.t("Rebuild Index") : vscode.l10n.t("Build Index"), COMMANDS.BUILTIN_UPDATE_INDEX));
  } else if (!analysis.awaitingEngine) {
    const health = source ? builtinReliability(vscode.l10n, source) : diagnostics.currentReliability;
    const problems = statusProblems(health);
    const waiting = builtinWaitingState(source);
    if (!waiting && !problems.length && (health.level !== "unavailable" || health.activity)) return [];
    const log = action("output", vscode.l10n.t("Show C Insight Log"), () => output.show(true));
    const reload = command("refresh", vscode.l10n.t("Reload Window"), "workbench.action.reloadWindow");
    if (source) {
      const index = analysis.indexDiagnostics;
      const update = command("refresh", vscode.l10n.t("Retry Index Update"), COMMANDS.BUILTIN_UPDATE_INDEX);
      const options = settings(vscode.l10n.t("Check Built-in Index Settings"), "cInsight.builtin");
      if (source.protection && !source.workerFailed && index) {
        const guard = source.protection;
        group(vscode.l10n.t("Review Index Protection"),
          action("settings-gear", vscode.l10n.t("Review Source Exclusions"),
            () => vscode.commands.executeCommand("workbench.action.openSettings", "cInsight.builtin.exclude"),
            protectionMessage(vscode.l10n, guard)),
          ...(guard.operation === "save" ? [update] : []), log,
          action("check", vscode.l10n.t("Dismiss Index Protection Warning"), () => index.clearProtection(guard),
            guard.operation + (guard.uri ? " · " + vscode.workspace.asRelativePath(vscode.Uri.parse(guard.uri)) : "")));
      }
      if (source.workerFailed || (source.state === "failed" && !source.updateError)) {
        group(vscode.l10n.t("The Built-in Index is unavailable."),
          ...(index && source.workerFailed ? [action("refresh", vscode.l10n.t("Restart Built-in Index Worker"), () => index.recover(),
            vscode.l10n.t("Check the saved index before resuming queries."))] : []), options, log, reload);
      } else if (source.updateError) {
        group(source.available ? vscode.l10n.t("Index update failed") : vscode.l10n.t("Index build failed"),
          update, command("sync", vscode.l10n.t("Rebuild Built-in Index…"), COMMANDS.BUILTIN_REBUILD_INDEX), options, log);
      } else if (waiting && index) {
        const scope = indexScopeId();
        group(waitingLabel(waiting), scope
          ? action("sync", vscode.l10n.t("Check Built-in Index"), async () => {
            if (scope !== indexScopeId() || !builtinWaitingState(index.status) ||
                vscode.workspace.getConfiguration("cInsight").get("engine") !== "builtin") return;
            // Unlike an explicit build, checking must not grant consent to rebuild a missing cache.
            await index.whenIdle();
          })
          : command("folder-opened", vscode.l10n.t("Open Folder…"), "workbench.action.files.openFolder"));
      }
      const count = actionableSkips(source);
      if (source.available && count) {
        group(vscode.l10n.t("Skipped files"),
          ...(index && activeCount(source, "budget") ? [action("database", vscode.l10n.t("Review Index Budget"),
            () => reviewIndexBudget(index), budgetAdvice(source))] : []),
          ...(index && activeCount(source, "size") ? [action("file", vscode.l10n.t("Review File Size Limit"),
            () => reviewFileSizeLimit(index))] : []),
          ...(index && activeCount(source, "encoding") ? [action("symbol-string",
            vscode.l10n.t("Resolve Decoding Failures ({count})", { count: activeCount(source, "encoding") }),
            () => reviewEncodingFailures(index))] : []),
          command("list-tree", vscode.l10n.t("Review Skipped Files ({count})", { count }), COMMANDS.OPEN_PROJECT_DIAGNOSTICS, SKIPS_ID));
      }
      if (source.cacheWarning) {
        group(vscode.l10n.t("Index cache unavailable"),
          action("info", vscode.l10n.t("Show Cache Details"), () => vscode.window.showInformationMessage(
            cacheWarningMessage(vscode.l10n, source.cacheWarning!), { modal: true, detail: source.cacheFile })), ...(source.workerFailed || waiting ? [] : [update]), log);
      }
    } else {
      for (const { code } of problems) {
        if (code === "clangd-not-ready") {
          if (analysis.analysisEngine === "microsoft") microsoftActions(context, group, reload, log);
          else clangdActions(context.manager, group, log);
        } else if (code === "database-restart-pending") {
          const pending = context.databaseRestarts?.pendingActions();
          if (pending) group(vscode.l10n.t("Pending automatic clangd restart"),
            action("refresh", vscode.l10n.t("Restart clangd Now"), pending.restart),
            action("debug-pause", vscode.l10n.t("Defer This Automatic Restart"), pending.defer),
            action("circle-slash", vscode.l10n.t("Disable Automatic Restart…"), pending.disable));
        } else if (code === "missing-includes") {
          group(vscode.l10n.t("Missing headers"),
            command("warning", vscode.l10n.t("Show Problems"), "workbench.actions.view.problems"),
            ...(analysis.analysisEngine === "microsoft"
              ? [settings(vscode.l10n.t("Check Microsoft C/C++ Settings"), "@ext:ms-vscode.cpptools")]
              : [selectDatabase(), settings(vscode.l10n.t("Check Fallback Flags"), "cInsight.fallbackFlags")]));
        } else if (code === "no-compilation-database" || code === "no-compile-command") {
          databaseActions(diagnostics, group, code === "no-compile-command");
        } else if (code === "macro-encoding") {
          macroActions(diagnostics, group);
        }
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
    title: context.analysis.setup?.message ?? (builtinWaitingState(context.analysis.sourceIndexStatus)
      ? vscode.l10n.t("Built-in Index") : vscode.l10n.t("C Insight: Resolve Analysis Issues")),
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
