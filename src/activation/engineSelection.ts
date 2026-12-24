import type { InsightLogger } from "../diagnostics/logger";
import * as vscode from "vscode";
import { access, constants, stat } from "node:fs/promises";
import * as path from "node:path";
import type { AnalysisEngine } from "../analysis/analysisEngineModel";
import { microsoftProviderStatus } from "../analysis/microsoftProviderStatus";
import { clangdCandidates } from "../clangd/clangdLocator";
import { COMMANDS } from "../ids";

const completed = "engineSelectionCompleted";
type Choice = vscode.QuickPickItem & { engine: AnalysisEngine };

export function needsEngineSelection(context: vscode.ExtensionContext): boolean {
  const config = vscode.workspace.getConfiguration("cInsight").inspect<string>("engine");
  const known = context.globalState.get<boolean>(completed)
    || context.globalState.get<boolean>("viewDiscoveryNoticeShown")
    || context.globalState.get<boolean>("microsoftEngineSemanticProviderNoticeShown")
    || context.workspaceState.get("cInsight.workspaceSession") !== undefined;
  return !known && config?.globalValue === undefined && config?.workspaceValue === undefined
    && config?.workspaceFolderValue === undefined;
}

// Probing the list must never execute a workspace-supplied binary or activate a provider.
async function hasClangd(): Promise<boolean> {
  const configured = vscode.workspace.getConfiguration("cInsight").get<string>("clangd.path");
  const candidates = configured ? [configured] : clangdCandidates();
  const directories = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const checks = candidates.flatMap(name => path.isAbsolute(name) ? [name] : directories.map(dir => path.join(dir, name)));
  return Promise.any(checks.map(async file => {
    await access(file, constants.X_OK);
    if (!(await stat(file)).isFile()) throw new Error();
    return true;
  })).catch(() => false);
}

export class EngineSelection implements vscode.Disposable {
  readonly pending: boolean;
  private attempted = false;
  private disposed = false;
  private task?: Promise<void>;
  private reloadPending = false;
  private lastNotifiedEngine?: string;
  constructor(private readonly context: vscode.ExtensionContext, private readonly output: InsightLogger) {
    this.pending = needsEngineSelection(context);
    context.subscriptions.push(this, vscode.commands.registerCommand(COMMANDS.SELECT_ENGINE, () => this.select()));
  }

  remember(): void {
    if (!this.context.globalState.get(completed)) {
      void this.context.globalState.update(completed, true).then(undefined, error =>
        this.output.warn("Engine", "Could not remember engine selection", error));
    }
  }

  suggest(): void {
    if (this.pending && !this.attempted && !this.reloadPending) void this.select();
  }

  select(): Promise<void> {
    this.attempted = true;
    return this.task ??= this.pick().catch(error => {
      if (!this.disposed) void vscode.window.showErrorMessage(vscode.l10n.t("Could not select an analysis engine: {error}", { error: String(error) }));
    }).finally(() => { this.task = undefined; });
  }

  changed(): void {
    if (this.disposed) return;
    // A settings write and its change event can complete in either order, even after dismissal.
    const engine = vscode.workspace.getConfiguration("cInsight").get<string>("engine", "clangd");
    if (engine === this.lastNotifiedEngine) return;
    this.lastNotifiedEngine = engine;
    this.remember();
    if (this.reloadPending) return;
    this.reloadPending = true;
    const reload = vscode.l10n.t("Reload Window");
    void vscode.window.showInformationMessage(
      vscode.l10n.t("C Insight analysis engine changed. Reload the window to apply it."), reload,
    ).then(choice => {
      if (choice === reload && !this.disposed) void vscode.commands.executeCommand("workbench.action.reloadWindow");
      this.reloadPending = false;
    });
  }

  private async choices(): Promise<Choice[]> {
    const ms = microsoftProviderStatus(vscode.window.activeTextEditor?.document.uri);
    const clangd = !vscode.workspace.isTrusted ? vscode.l10n.t("Requires workspace trust")
      : await hasClangd() ? vscode.l10n.t("Executable found") : vscode.l10n.t("Executable not found");
    const available = vscode.l10n.t("Available");
    return [
      { engine: "clangd", label: "clangd", description: clangd,
        detail: vscode.l10n.t("Accurate compiler analysis. Use your project's compile commands for best results.") },
      { engine: "builtin", label: vscode.l10n.t("Built-in Index"), description: available,
        detail: vscode.l10n.t("Browse C/C++ out of the box with syntax-based analysis. No compiler required.") },
      { engine: "microsoft", label: "Microsoft C/C++", description: ms.state === "verified" ? available :
        !ms.extensionInstalled ? vscode.l10n.t("Not installed in this extension host") :
        ms.state === "ambiguous" ? vscode.l10n.t("Provider conflict") : vscode.l10n.t("Check IntelliSense settings"),
        detail: vscode.l10n.t("Use the Microsoft C/C++ extension and its IntelliSense configuration.") },
    ];
  }

  private async pick(): Promise<void> {
    const selected = await vscode.window.showQuickPick(this.choices(), {
      title: vscode.l10n.t("C Insight: Select Analysis Engine…"), matchOnDetail: true,
    });
    if (!selected || this.disposed) return;
    const options = [{ label: vscode.l10n.t("Set as User Default"), target: vscode.ConfigurationTarget.Global }];
    const workspace = vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile;
    if (workspace) options.unshift({ label: vscode.l10n.t("This Workspace Only"), target: vscode.ConfigurationTarget.Workspace });
    const scope = await vscode.window.showQuickPick(options, {
      title: selected.label, placeHolder: vscode.l10n.t("Where should C Insight save this choice? Press Esc to cancel."),
    });
    if (!scope || this.disposed) return;
    const config = vscode.workspace.getConfiguration("cInsight");
    const before = config.get<string>("engine");
    this.lastNotifiedEngine = undefined;
    await config.update("engine", selected.engine, scope.target);
    if (this.disposed) return;
    this.remember();
    const effective = vscode.workspace.getConfiguration("cInsight").get<string>("engine");
    if (effective !== selected.engine) {
      void vscode.window.showInformationMessage(vscode.l10n.t("The choice was saved, but a higher-priority setting still selects {engine}.", {engine: effective ?? ""}));
    } else if (this.pending || before !== effective) {
      // Picking the schema default may not emit a configuration change.
      this.changed();
    }
  }

  dispose(): void { this.disposed = true; }
}
