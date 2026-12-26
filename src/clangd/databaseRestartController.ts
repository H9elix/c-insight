import * as vscode from "vscode";
import { compilationDatabaseChangePresentation, type PresentedAnalysisEngine } from "../analysis/enginePresentation";
import { saveGuidedSetting } from "../configuration/guidedSetting";
import type { DatabaseLog } from "../diagnostics/databaseLog";
import type { InsightLogger, Trace } from "../diagnostics/logger";
import type { ProjectDiagnostics } from "../diagnostics/projectDiagnostics";
import { COMMANDS } from "../ids";
import type { ClangdState } from "../models/types";
import type { ClangdManager } from "./clangdManager";
import {
  DATABASE_DEBOUNCE, DATABASE_STABILITY, databaseChange, idleSeconds, restartDeadline,
  sameDatabase, type DatabaseVersion,
} from "./databaseRestartPolicy";

const AUTO = "cInsight.clangd.autoRestartOnCompilationDatabaseChange";
const IDLE = "cInsight.clangd.autoRestartIdleSeconds";
type Change = "created" | "changed" | "deleted";
interface Request {
  version: DatabaseVersion;
  automatic: boolean;
  immediate?: boolean;
  trace?: Trace;
}

interface Dependencies {
  engine: PresentedAnalysisEngine;
  manager: ClangdManager;
  diagnostics: ProjectDiagnostics;
  log: InsightLogger;
  databaseLog: DatabaseLog;
  active: () => boolean;
  invalidate: () => void;
  markStale: () => void;
  refresh: () => void;
}

export class DatabaseRestartController implements vscode.Disposable {
  private loaded?: Promise<DatabaseVersion | undefined>;
  private request?: Request;
  private batch = new Map<string, Change>();
  private sequence = 0;
  private debounce?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  private lastEdit = -Infinity;
  private lastWrite = -Infinity;
  private lastAutomatic = -Infinity;
  private checking = false;
  private disposed = false;
  private restarting = false;
  private paused = false;

  constructor(private readonly deps: Dependencies) {}

  private get enabled(): boolean {
    return vscode.workspace.getConfiguration().get<boolean>(AUTO) === true;
  }

  private get ready(): boolean {
    const state = this.deps.manager.currentState;
    return !this.disposed && this.deps.active() && this.deps.engine === "clangd" &&
      (state === "ready" || state === "indexing");
  }

  stateChanged(state: ClangdState): void {
    if (this.disposed) return;
    const { diagnostics, engine } = this.deps;
    if (engine === "clangd" && state === "starting") {
      // Capture the selection made for this launch, not the last watched write.
      this.clearRequest();
      this.loaded = diagnostics.refreshWithDatabase().catch(() => undefined);
      return;
    }
    void diagnostics.refresh();
    if (engine !== "clangd") return;
    if (state === "failed" || state === "stopped" || state === "restarting") this.clearRequest();
    if (this.ready) {
      this.paused = false;
      this.schedule();
    }
  }

  edited(): void {
    this.lastEdit = Date.now();
    // The timer checks the current deadline when it fires, not on each keystroke.
  }

  configurationChanged(event: vscode.ConfigurationChangeEvent): void {
    if (event.affectsConfiguration("cInsight.engine") && !this.deps.active()) {
      this.clearRequest();
    } else if (event.affectsConfiguration(AUTO) && !this.enabled) {
      this.defer();
    } else if (event.affectsConfiguration(IDLE)) this.schedule();
  }

  changed(uri: vscode.Uri, change: Change): void {
    if (this.disposed || !this.deps.active() || this.deps.engine === "builtin") return;
    this.deps.databaseLog.event(uri.fsPath, change);
    this.batch.set(uri.fsPath, change);
    this.checking = true;
    clearTimeout(this.timer);
    this.enqueue(uri.fsPath, change, Date.now(), DATABASE_DEBOUNCE, false);
  }

  private enqueue(file: string, change: Change, time: number, delay: number, retry: boolean): void {
    clearTimeout(this.debounce);
    const sequence = ++this.sequence;
    this.debounce = setTimeout(() => {
      const trace = retry ? this.deps.log.trace("CompilationDB", "Rechecking incomplete database")
        : this.deps.databaseLog.takeBatch(file, change);
      void this.inspect(sequence, time, change, retry, trace).catch(error => {
        if (sequence !== this.sequence) return;
        this.checking = false;
        this.clearRequest();
        this.deps.log.error("CompilationDB", "Compilation database refresh failed", error);
      });
    }, delay);
  }

  private async inspect(sequence: number, time: number, change: Change, retry: boolean, trace?: Trace): Promise<void> {
    const { diagnostics, engine, active } = this.deps;
    const before = diagnostics.selectedDatabase?.path;
    const wasActive = !!before && this.batch.has(before);
    trace?.(() => `activeBefore=${wasActive} engine=${engine}`);
    diagnostics.invalidateCompilationDatabase();
    const version = await diagnostics.refreshWithDatabase(undefined, trace);
    const loaded = await this.loaded;
    if (sequence !== this.sequence) return;
    this.checking = false;
    const isActive = !!version?.path && this.batch.has(version.path);
    const removed = !!loaded?.path && this.batch.get(loaded.path) === "deleted" && version?.path !== loaded.path;
    trace?.(() => `activeAfter=${isActive}`);
    if (!version || !active() || (!wasActive && !isActive && !removed)) {
      this.batch.clear();
      trace?.("decision=skip reason=inactive-path");
      this.schedule();
      return;
    }
    const kind = databaseChange(loaded, version);
    if (engine === "clangd" && kind === "invalid" && !retry) {
      this.checking = true;
      trace?.("decision=wait reason=incomplete");
      this.enqueue(version.path!, change, time, DATABASE_STABILITY - DATABASE_DEBOUNCE, true);
      return;
    }
    this.batch.clear();
    if (engine === "microsoft") {
      this.deps.invalidate();
      this.deps.markStale();
      return this.prompt({ version, automatic: false, trace }, change, false);
    }
    this.lastWrite = time;
    if (kind === "unchanged") {
      this.clearRequest();
      trace?.("decision=skip reason=unchanged");
      return;
    }
    if (this.request && sameDatabase(this.request.version, version)) {
      trace?.("decision=skip reason=already-handled");
      this.schedule();
      return;
    }
    this.clearRequest();
    this.deps.invalidate();
    this.deps.markStale();
    if (kind === "invalid") {
      trace?.("decision=skip reason=invalid-database");
      return;
    }
    const canAuto = !removed && (kind === "created" || kind === "changed");
    const request = this.request = { version, automatic: canAuto && this.enabled && !this.paused, trace };
    if (request.automatic) {
      trace?.("decision=queue-restart");
      this.schedule();
    } else {
      await this.prompt(request, removed ? "deleted" : kind === "unknown" ? change : kind, canAuto && !this.enabled);
    }
  }

  private async prompt(request: Request, change: Change, offer: boolean): Promise<void> {
    const { trace } = request;
    const presentation = compilationDatabaseChangePresentation(vscode.l10n, this.deps.engine, change);
    trace?.(() => `decision=prompt-${presentation.primaryAction.action} reason=active-path-event`);
    const action = await vscode.window.showInformationMessage<vscode.MessageItem & {
      action: "restart" | "reload" | "later" | "allow";
    }>(presentation.message, presentation.primaryAction,
      ...(offer ? [{ title: vscode.l10n.t("Allow Automatic Restart…"), action: "allow" as const }] : []),
      presentation.later);
    trace?.(() => `choice=${action?.action ?? "dismissed"}`);
    if (this.disposed || !this.deps.active()) return;
    if (action?.action === "reload") return vscode.commands.executeCommand("workbench.action.reloadWindow");
    if (request !== this.request) return;
    if (action?.action === "restart") return this.restart(request, false);
    if (action?.action === "allow") {
      const result = await saveGuidedSetting({ key: AUTO, value: true,
        valid: () => request === this.request && this.ready,
        impact: vscode.l10n.t("Restart clangd now and automatically after future compile command changes when editing is idle. Analysis pauses briefly during restart.") });
      if (result?.effective && this.enabled && request === this.request) {
        request.automatic = true;
        await this.restart(request, true);
      }
    }
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const request = this.request;
    if (!request || !this.ready || this.restarting) return;
    if (request.immediate && !this.checking) {
      void this.restart(request, false);
      return;
    }
    if (!request.automatic || this.paused || !this.enabled) return;
    this.deps.diagnostics.setDatabaseRestartPending(true);
    if (this.checking) return;
    const idle = idleSeconds(vscode.workspace.getConfiguration().get(IDLE));
    const delay = restartDeadline(this.lastWrite, this.lastEdit, this.lastAutomatic, idle) - Date.now();
    if (delay <= 0) {
      void this.restart(request, true);
      return;
    }
    request.trace?.(() => `waiting idleSeconds=${idle} delayMs=${delay}`);
    this.timer = setTimeout(() => this.schedule(), delay);
  }

  /** Capture the displayed request so a stale Quick Pick cannot dismiss a newer change. */
  pendingActions() {
    const request = this.request;
    if (!request?.automatic) return;
    return {
      restart: () => this.restart(request, false),
      defer: () => { if (request === this.request) this.defer(); },
      disable: () => saveGuidedSetting({ key: AUTO, value: false,
        valid: () => request === this.request && this.ready,
        impact: vscode.l10n.t("Cancel the pending restart and ask before restarting clangd on future database changes.") }),
    };
  }

  private defer(): void {
    if (this.request?.automatic) {
      this.request.automatic = false;
      this.request.immediate = false;
      this.request.trace?.("decision=defer");
      clearTimeout(this.timer);
      this.deps.diagnostics.setDatabaseRestartPending(false);
    }
  }

  private clearRequest(): void {
    this.request = undefined;
    clearTimeout(this.timer);
    this.deps.diagnostics.setDatabaseRestartPending(false);
  }

  private async restart(request: Request, automatic: boolean): Promise<void> {
    if (!this.ready || this.restarting || request !== this.request) return;
    if (this.checking) {
      // The click applies only if the in-progress read confirms the same commands.
      request.immediate = true;
      return;
    }
    this.restarting = true;
    if (automatic) this.lastAutomatic = Date.now();
    this.clearRequest();
    request.trace?.(() => `restart started automatic=${automatic}`);
    try {
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: automatic ? vscode.l10n.t("C Insight: Automatically restarting clangd to reload compile commands")
          : vscode.l10n.t("Reloading C Insight compilation database"),
      }, () => this.deps.manager.restart("database"));
      request.trace?.("restart completed");
      if (!this.disposed) this.deps.refresh();
    } catch (error) {
      this.paused = true;
      this.clearRequest();
      this.deps.log.error("CompilationDB", "clangd restart failed", error);
      if (!this.disposed) void this.reportFailure();
    } finally {
      this.restarting = false;
      this.schedule();
    }
  }

  private async reportFailure(): Promise<void> {
    const retry = vscode.l10n.t("Restart clangd");
    const output = vscode.l10n.t("Show C Insight Log");
    const diagnostics = vscode.l10n.t("Open Project Diagnostics");
    const choice = await vscode.window.showErrorMessage(
      vscode.l10n.t("C Insight: clangd restart failed. Automatic database restarts are paused until clangd starts successfully."),
      retry, output, diagnostics);
    if (this.disposed) return;
    if (choice === output) this.deps.log.show(true);
    if (choice === retry) await vscode.commands.executeCommand(COMMANDS.RESTART_CLANGD);
    if (choice === diagnostics) await vscode.commands.executeCommand(COMMANDS.OPEN_PROJECT_DIAGNOSTICS);
  }

  dispose(): void {
    this.disposed = true;
    this.sequence++;
    clearTimeout(this.debounce);
    clearTimeout(this.timer);
  }
}
