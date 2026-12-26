import type { InsightLogger, Trace } from "../diagnostics/logger";
import * as vscode from "vscode";
import {
  CloseAction,
  ErrorAction,
  LanguageClientOptions,
  ServerOptions,
  State,
  WorkDoneProgressBegin,
  WorkDoneProgressEnd,
  WorkDoneProgressReport,
} from "vscode-languageclient/node";
import type { LanguageClient } from "vscode-languageclient/node";
import { readConfiguration } from "../configuration/configuration";
import { ClangdState } from "../models/types";
import { buildClangdArguments } from "./clangdArguments";
import { ClangdInstallation, locateClangd } from "./clangdLocator";
import {
  ClangdRecoveryPolicy,
  isBrokenClangdTransportError,
} from "./clangdRecovery";
import { resolveCompilationDatabase } from "./compilationDatabase";
import {
  IndexProgressState,
  initialIndexProgress,
  updateIndexProgress,
} from "./indexProgress";
import { NavigationLanguageClient } from "./navigationLanguageClient";
import { isPrivateMacroDocument } from "./privateMacroDocuments";

export class ClangdManager implements vscode.Disposable {
  private failure?: "trust" | "location" | "startup" | "crash";
  private client?: LanguageClient;
  private startPromise?: Promise<LanguageClient>;
  private restartPromise?: Promise<LanguageClient>;
  private installation?: ClangdInstallation;
  private state: ClangdState = "stopped";
  private readonly stateEmitter = new vscode.EventEmitter<ClangdState>();
  private readonly started = new vscode.EventEmitter<void>();
  readonly onDidStart = this.started.event;
  private readonly indexProgressEmitter =
    new vscode.EventEmitter<IndexProgressState>();
  private indexProgress = initialIndexProgress(true);
  private readonly disposables: vscode.Disposable[] = [];

  readonly onDidChangeState = this.stateEmitter.event;
  readonly onDidChangeIndexProgress = this.indexProgressEmitter.event;

  constructor(
    private readonly output: InsightLogger,
    private readonly clangdOutput: vscode.LogOutputChannel,
    private readonly awaitingEngineSelection = false,
  ) {}

  get currentState(): ClangdState {
    return this.state;
  }

  get failureReason() { return this.failure; }

  startupFailureMessage(error: unknown): string {
    if (this.failure === "location") {
      const configured = readConfiguration().clangdPath;
      return configured ? vscode.l10n.t("Cannot run clangd at {path}. Check the path and executable permissions.", { path: configured })
        : vscode.l10n.t("No usable clangd executable found");
    }
    if (this.failure === "trust") return vscode.l10n.t("Requires workspace trust");
    return error instanceof Error ? error.message : String(error);
  }

  get languageClient(): LanguageClient | undefined {
    return this.client;
  }

  get currentIndexProgress(): IndexProgressState {
    return this.indexProgress;
  }

  get clangdInstallation(): ClangdInstallation | undefined {
    return this.installation;
  }

  get supportsOutgoingCalls(): boolean {
    return (this.installation?.major ?? 0) >= 20;
  }

  showLog(): void {
    this.clangdOutput.show(true);
  }

  useMicrosoftProvider(): void {
    this.installation = undefined;
    this.setIndexProgress(initialIndexProgress(false));
    this.setState("ready");
  }

  failExternalEngine(): void {
    this.installation = undefined;
    this.setIndexProgress(initialIndexProgress(false));
    this.setState("failed");
  }

  async start(): Promise<LanguageClient> {
    return this.restartPromise ?? this.ensureStarted();
  }

  private async ensureStarted(): Promise<LanguageClient> {
    if (this.awaitingEngineSelection) throw new vscode.CancellationError();
    if (this.client?.state === State.Running) {
      return this.client;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    const trace = this.output.trace("Engine", "Starting clangd");
    const startedAt = trace ? performance.now() : 0;
    const promise = this.startInternal(trace);
    this.startPromise = promise;
    try {
      const client = await promise;
      trace?.(() => `ready durationMs=${Math.round(performance.now() - startedAt)}`);
      this.started.fire();
      return client;
    } catch (error) {
      this.failure ??= "startup";
      trace?.(() => `failed stage=${this.failure} durationMs=${Math.round(performance.now() - startedAt)}`);
      this.output.error("Engine", `clangd ${this.failure} failed`, error);
      this.setState("failed");
      throw error;
    } finally {
      if (this.startPromise === promise) {
        this.startPromise = undefined;
      }
    }
  }

  private async startInternal(trace?: Trace): Promise<LanguageClient> {
    this.failure = undefined;
    this.installation = undefined;
    if (!vscode.workspace.isTrusted) {
      this.failure = "trust";
      throw new Error("C Insight does not start clangd in an untrusted workspace.");
    }

    this.setState("locating");
    const config = readConfiguration();
    this.setIndexProgress(initialIndexProgress(config.backgroundIndex));
    const installation = await locateClangd(config.clangdPath, trace).catch(error => {
      this.failure = "location";
      throw error;
    });
    this.installation = installation;
    const command = installation.command;

    const compilationDatabase = await resolveCompilationDatabase();
    const args = buildClangdArguments(
      config,
      compilationDatabase?.directory,
    );
    this.output.info("Engine", () => `Selected clangd ${/version (\d[\d.]*)/i.exec(installation.version)?.[1] ?? installation.major}`);
    if (compilationDatabase) {
      this.output.info("CompilationDB", () => `Selected (${compilationDatabase.source}): ${this.output.file(compilationDatabase.path)}`);
    } else {
      this.output.warn("CompilationDB", "Not found; using fallback flags");
    }
    this.output.info("Engine", () => `Starting clangd: ${config.clangdPath ? this.output.file(command) : command} (${args.length} arguments)`);
    this.setState("starting");

    const serverOptions: ServerOptions = {
      command,
      args,
      options: {
        cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      },
    };
    const recoveryPolicy = new ClangdRecoveryPolicy();
    const clientOptions: LanguageClientOptions = {
      documentSelector: [
        { scheme: "file", language: "c" },
        { scheme: "file", language: "cpp" },
        { scheme: "file", language: "objective-c" },
        { scheme: "file", language: "objective-cpp" },
      ],
      workspaceFolder: vscode.workspace.workspaceFolders?.[0],
      outputChannel: this.clangdOutput,
      traceOutputChannel: this.clangdOutput,
      initializationOptions: {
        fallbackFlags: config.fallbackFlags,
      },
      middleware: {
        handleDiagnostics: (uri, diagnostics, next) => {
          if (!isPrivateMacroDocument(uri.toString())) next(uri, diagnostics);
        },
        provideReferences: async (document, position, context, token, next) => {
          const result = await next(document, position, context, token);
          return result?.filter(item => !isPrivateMacroDocument(item.uri.toString()));
        },
        handleWorkDoneProgress: (token, params, next) => {
          if (
            token === "backgroundIndexProgress" ||
            ("title" in params &&
              params.title?.toLowerCase() === "indexing")
          ) {
            this.handleIndexProgress(params);
          }
          next(token, params);
        },
      },
      errorHandler: {
        error: (error, _message, count) => ({
          action:
            isBrokenClangdTransportError(error) || !count || count <= 3
              ? ErrorAction.Continue
              : ErrorAction.Shutdown,
          handled: true,
        }),
        closed: () => {
          const decision = recoveryPolicy.recordUnexpectedClose();
          this.output.debug("Engine", () => `unexpected-close recovery=${decision.action} crashes=${decision.crashCount}`);
          if (decision.action === "restart") {
            this.setIndexProgress(
              initialIndexProgress(config.backgroundIndex),
            );
            this.setState("restarting");
            this.output.warn("Engine",
              `clangd exited unexpectedly; automatic restart ${decision.crashCount}/${decision.maxAutomaticRestarts}.`,
            );
            return {
              action: CloseAction.Restart,
              handled: true,
              message: `clangd connection closed unexpectedly. Restarting automatically (${decision.crashCount}/${decision.maxAutomaticRestarts}).`,
            };
          }

          this.failure = "crash";
          this.setState("failed");
          this.output.error("Engine",
            `clangd crashed ${decision.crashCount} times within ${Math.round(decision.windowMs / 60_000)} minutes; automatic restart stopped.`,
          );
          return {
            action: CloseAction.DoNotRestart,
            handled: true,
            message:
              "clangd repeatedly exited unexpectedly. Automatic restart stopped; inspect C Insight: clangd, then use C Insight: Restart clangd.",
          };
        },
      },
      synchronize: {
        fileEvents: vscode.workspace.createFileSystemWatcher(
          "**/{compile_commands.json,.clangd}",
        ),
      },
    };

    const client = new NavigationLanguageClient(
      "cInsight.clangd",
      "C Insight clangd",
      serverOptions,
      clientOptions,
    );
    this.client = client;
    this.disposables.push(
      client.onDidChangeState((event) => {
        if (event.newState === State.Running) {
          this.failure = undefined;
          client.resetTransportFailureLogging();
          this.setState("ready");
        } else if (
          event.newState === State.Stopped &&
          this.state !== "stopped" &&
          this.state !== "restarting"
        ) {
          this.setState("failed");
        }
      }),
    );
    try {
      await client.start();
      this.setState(
        this.indexProgress.status === "indexing" ? "indexing" : "ready",
      );
      return client;
    } catch (error) {
      this.client = undefined;
      throw error;
    }
  }

  async restart(reason: "manual" | "database" | "configuration" = "manual"): Promise<LanguageClient> {
    if (this.restartPromise) {
      // A configuration change can arrive after the in-flight launch read its
      // arguments. Serialize it; duplicate user/database requests share one launch.
      if (reason !== "configuration") return this.restartPromise;
      await this.restartPromise.catch(() => undefined);
      if (this.restartPromise) return this.restartPromise;
    }
    const restart = this.restartInternal(reason);
    this.restartPromise = restart;
    try {
      return await restart;
    } finally {
      this.restartPromise = undefined;
    }
  }

  private async restartInternal(reason: string): Promise<LanguageClient> {
    this.output.debug("Engine", () => `restart reason=${reason}`);
    if (this.awaitingEngineSelection) throw new vscode.CancellationError();
    this.setState("restarting");
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }
    if (this.client) {
      await this.client.stop().catch((error: unknown) => {
        this.output.error("Engine", "Failed to stop clangd", error);
      });
      this.client = undefined;
    }
    return this.ensureStarted();
  }

  async stop(): Promise<void> {
    this.setState("stopped");
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }
    if (this.client) {
      await this.client.stop().catch((error: unknown) => {
        this.output.error("Engine", "Failed to stop clangd", error);
      });
      this.client = undefined;
    }
  }

  dispose(): void {
    void this.stop();
    this.disposables.forEach((item) => item.dispose());
    this.stateEmitter.dispose();
    this.started.dispose();
    this.indexProgressEmitter.dispose();
  }

  private handleIndexProgress(
    value:
      | WorkDoneProgressBegin
      | WorkDoneProgressReport
      | WorkDoneProgressEnd,
  ): void {
    this.setIndexProgress(updateIndexProgress(this.indexProgress, value));
    if (value.kind === "begin" || value.kind === "report") {
      this.setState("indexing");
    } else if (this.client?.state === State.Running) {
      this.setState("ready");
    }
  }

  private setIndexProgress(progress: IndexProgressState): void {
    this.indexProgress = progress;
    this.indexProgressEmitter.fire(progress);
  }

  private setState(state: ClangdState): void {
    if (this.state === state) {
      return;
    }
    this.state = state;
    this.output.info("Engine", `Analysis engine state: ${state}`);
    this.stateEmitter.fire(state);
  }
}
