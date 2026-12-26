import type { DatabaseLog } from "./databaseLog";
import { commandDigest, type DatabaseVersion } from "../clangd/databaseRestartPolicy";
import type { Trace } from "./logger";
import { readFile, stat } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { ClangdManager } from "../clangd/clangdManager";
import { AnalysisService } from "../analysis/analysisService";
import { builtinWaitingState, emptyBuiltinStats } from "../builtin/model";
import { editorConflicts } from "../builtin/editorIntegration";
import { builtinFileNodes, runBuiltinFileAction } from "./builtinFileDiagnostics";
import { CallHierarchyRepository } from "../callHierarchy/callHierarchyRepository";
import {
  AnalysisEngine,
  configuredAnalysisEngine,
} from "../analysis/analysisEngine";
import { microsoftProviderStatus } from "../analysis/microsoftProviderStatus";
import { runtimeDiagnostics } from "./runtimeDiagnostics";
import {
  CompilationDatabaseSelection,
  invalidateCompilationDatabaseResolution,
  resolveCompilationDatabase,
} from "../clangd/compilationDatabase";
import {
  isCppDocument,
  readConfiguration,
} from "../configuration/configuration";
import { TreeNode } from "../views/treeNode";
import { heapLabel, progressPresentation, timingLines, waitingLabel } from "./builtinProgressPresentation";
import {
  CompilationDatabaseEntry,
  DiagnosticsReportRedaction,
  ProjectDiagnosticsReport,
  analyzeCompileCommand,
  compilationCommand,
  emptyDiagnosticCounts,
  isMissingInclude,
  redactProjectDiagnosticsReport,
  renderProjectDiagnosticsText,
} from "./projectDiagnosticsModel";
import {
  AnalysisReliability,
  builtinReliability,
  protectionMessage,
  evaluateReliability,
  cacheWarningMessage,
} from "./analysisReliability";

interface CachedDatabase {
  path: string;
  mtimeMs: number;
  ctimeMs: number;
  digest?: string;
  entries: Map<string, CompilationDatabaseEntry>;
}

export class ProjectDiagnostics implements vscode.Disposable {
  private cachedDatabase?: CachedDatabase;
  private databaseSelection?: CompilationDatabaseSelection;
  private generation = 0;
  private readonly emitter = new vscode.EventEmitter<TreeNode[]>();
  private readonly reliabilityEmitter =
    new vscode.EventEmitter<AnalysisReliability>();
  private reliability: AnalysisReliability = {
    level: "unavailable",
    activity: "starting",
    issues: [],
  };
  private report?: ProjectDiagnosticsReport;

  readonly onDidRefresh = this.emitter.event;
  readonly onDidChangeReliability = this.reliabilityEmitter.event;

  constructor(
    private readonly manager: ClangdManager,
    private readonly analysis: AnalysisService,
    private readonly context: vscode.ExtensionContext,
    private readonly engine: AnalysisEngine = configuredAnalysisEngine(),
    private readonly callRepository?: CallHierarchyRepository,
    private readonly databaseLog?: DatabaseLog,
    private readonly colorDiagnostics?: TreeNode,
  ) {}

  async refresh(
    editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor,
    event?: Trace,
  ): Promise<void> {
    await this.refreshWithDatabase(editor, event);
  }

  async refreshWithDatabase(
    editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor,
    event?: Trace,
  ): Promise<DatabaseVersion | undefined> {
    const generation = ++this.generation;
    if (this.analysis.awaitingEngine) return;
    const result = await this.build(editor, event);
    if (generation === this.generation) {
      this.reliability = result.reliability;
      this.report = result.report;
      this.emitter.fire(result.roots);
      this.reliabilityEmitter.fire(this.currentReliability);
    }
    return result.database;
  }

  invalidateCompilationDatabase(): void {
    this.cachedDatabase = undefined;
    invalidateCompilationDatabaseResolution();
  }

  private restartPending = false;

  setDatabaseRestartPending(pending: boolean): void {
    if (pending === this.restartPending) return;
    this.restartPending = pending;
    this.reliabilityEmitter.fire(this.currentReliability);
  }

  get currentReliability(): AnalysisReliability {
    if (!this.restartPending) return this.reliability;
    return {
      ...this.reliability,
      level: this.reliability.level === "reliable" ? "limited" : this.reliability.level,
      issues: [{ code: "database-restart-pending", message: vscode.l10n.t(
        "The compilation database changed. Waiting for an idle period to restart clangd automatically. Results may be outdated.") },
      ...this.reliability.issues],
    };
  }

  get selectedDatabase() { return this.databaseSelection; }
  get currentDatabase() { return this.report?.compilationDatabase; }
  async builtinFileAction(arg: unknown): Promise<void> {
    const service = this.analysis.indexDiagnostics;
    if (!service) return;
    try { await runBuiltinFileAction(service, arg); }
    catch (error) {
      if (!(error instanceof vscode.CancellationError)) {
        void vscode.window.showErrorMessage(vscode.l10n.t("C Insight could not complete this action: {error}", { error: String(error) }));
      }
    } finally { await this.refresh(); }
  }
  get currentSource() { return this.report?.currentFile?.path; }

  async copyReport(format: "text" | "json"): Promise<void> {
    const report = await this.latestExportReport();
    await vscode.env.clipboard.writeText(
      format === "json"
        ? `${JSON.stringify(report, undefined, 2)}\n`
        : renderProjectDiagnosticsText(report),
    );
    void vscode.window.showInformationMessage(
      vscode.l10n.t("C Insight: Project diagnostics report copied."),
    );
  }

  async exportReport(format: "text" | "json"): Promise<void> {
    const report = await this.latestExportReport();
    const uri = await vscode.window.showSaveDialog({
      title: vscode.l10n.t("Export C Insight Project Diagnostics ({format})", { format: format.toUpperCase() }),
      defaultUri: vscode.Uri.joinPath(
        vscode.workspace.workspaceFolders?.[0]?.uri ??
          vscode.Uri.file(process.cwd()),
        `c-insight-project-diagnostics.${format === "json" ? "json" : "txt"}`,
      ),
      filters:
        format === "json"
          ? { JSON: ["json"] }
          : { Text: ["txt"] },
    });
    if (!uri) {
      return;
    }
    const content =
      format === "json"
        ? `${JSON.stringify(report, undefined, 2)}\n`
        : renderProjectDiagnosticsText(report);
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
    void vscode.window.showInformationMessage(
      vscode.l10n.t("C Insight: Project diagnostics exported to {path}", { path: uri.fsPath }),
    );
  }

  dispose(): void {
    this.emitter.dispose();
    this.reliabilityEmitter.dispose();
  }

  private async build(
    editor: vscode.TextEditor | undefined,
    event?: Trace,
  ): Promise<{
    roots: TreeNode[];
    reliability: AnalysisReliability;
    report: ProjectDiagnosticsReport;
    database: DatabaseVersion;
  }> {
    const installation = this.manager.clangdInstallation;
    const sourceIndex = this.analysis.sourceIndexStatus;
    const waiting = builtinWaitingState(sourceIndex);
    const builtinProgress = sourceIndex?.progress && progressPresentation(sourceIndex.progress, Boolean(sourceIndex.available));
    const counts = sourceIndex?.progress ? sourceIndex.progress.files : sourceIndex;
    const checked = sourceIndex?.progress ? sourceIndex.progress.files?.completed : sourceIndex?.checked;
    const backgroundState = waiting ? waitingLabel(waiting) : sourceIndex?.updateError
      ? (sourceIndex.available ? vscode.l10n.t("Failed; previous index retained") : vscode.l10n.t("Failed"))
      : sourceIndex?.progress || sourceIndex?.updating
        ? (sourceIndex.available ? vscode.l10n.t("Updating; previous index available") : vscode.l10n.t("Indexing"))
        : sourceIndex?.pendingChanges ? vscode.l10n.t("Pending") : vscode.l10n.t("Idle");
    const state = this.engine === "builtin" ? sourceIndex?.state ?? "idle" : this.manager.currentState;
    const external = this.engine === "builtin" ? editorConflicts() : [];
    const config = readConfiguration();
    const engineLabel = this.engine === "builtin" ? vscode.l10n.t("Built-in Index")
      : this.engine === "microsoft" ? vscode.l10n.t("Microsoft C/C++ language service (cpptools)") : "clangd";
    const databaseSelection = this.engine === "builtin" ? undefined : await resolveCompilationDatabase();
    this.databaseSelection = databaseSelection;
    const databasePath = databaseSelection?.path;
    let database: CachedDatabase | undefined;
    let databaseError: string | undefined;
    if (!databaseSelection) this.databaseLog?.observe(undefined, event);
    else {
      try {
        database = await this.loadDatabase(databaseSelection, event);
      } catch (error) {
        databaseError = String(error);
        event?.("diagnostics=database-read-or-parse-failed comparison=unknown");
      }
    }
    const document =
      editor && isCppDocument(editor.document) ? editor.document : undefined;
    const microsoftStatus =
      this.engine === "microsoft"
        ? microsoftProviderStatus(document?.uri)
        : undefined;
    const entry = document
      ? database?.entries.get(normalizeFile(document.uri.fsPath))
      : undefined;
    const currentIsSource = Boolean(
      document && /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(document.uri.fsPath),
    );
    const inferredEntry =
      document && !currentIsSource && !entry
        ? inferHeaderEntry(database, document.uri.fsPath)
        : undefined;
    const inspectedEntry = entry ?? inferredEntry?.entry;
    const diagnostics = diagnosticNodes(document);
    const currentMissingIncludes = document
      ? vscode.languages
          .getDiagnostics(document.uri)
          .filter((item) => isMissingInclude(item.message)).length
      : 0;
    const reliability = this.engine === "builtin" ? builtinReliability(vscode.l10n, sourceIndex ?? emptyBuiltinStats()) : evaluateReliability(vscode.l10n, {
      macroEncodingIssue: this.engine === "clangd" ? this.analysis.macroEncodingIssue(document?.uri) : undefined,
      clangdState: microsoftStatus && microsoftStatus.state !== "verified" && state === "ready" ? "failed" : state,
      engineLabel,
      indexStatus: this.manager.currentIndexProgress.status,
      indexPercentage: this.engine === "clangd" ? this.manager.currentIndexProgress.percentage : undefined,
      hasCompilationDatabase:
        this.engine === "microsoft" ? true : Boolean(database),
      currentSourceFile:
        this.engine === "microsoft" ? false : currentIsSource,
      hasCompileCommand: this.engine === "microsoft" ? true : Boolean(entry),
      missingIncludes: currentMissingIncludes,
    });
    if (microsoftStatus && microsoftStatus.state !== "verified" && !reliability.activity) {
      const failure = reliability.issues.find(issue => issue.code === "clangd-not-ready");
      if (failure) failure.message = microsoftStatus.detail;
    }
    if (this.engine === "clangd") {
      for (const issue of reliability.issues) {
        if (issue.code === "clangd-not-ready" && !reliability.activity) {
          switch (this.manager.failureReason) {
            case "location": issue.message = vscode.l10n.t("No usable clangd executable found"); break;
            case "trust": issue.message = vscode.l10n.t("Requires workspace trust"); break;
            case "crash": issue.message = vscode.l10n.t("clangd stopped unexpectedly"); break;
            default: issue.message = vscode.l10n.t("clangd failed to start");
          }
        } else if (issue.code === "no-compilation-database" && databaseError) {
          issue.message = vscode.l10n.t("Cannot read compile_commands.json");
        }
      }
    }

    const extension = extensionInformation(this.context);
    const callersMode = vscode.workspace
      .getConfiguration("cInsight.microsoft")
      .get<string>("callersMode", "references");
    const callerEvidence = this.callRepository?.microsoftCallerEvidenceStats();
    const calleeEvidence = this.callRepository?.microsoftCalleeEvidenceStats();
    const microsoftNavigationEvidence = Object.entries(
      runtimeDiagnostics.snapshot().counters,
    ).filter(([name]) =>
      name.startsWith("microsoft.navigation.") ||
      name.startsWith("microsoft.preview.")
    );

    const roots: TreeNode[] = [
      group(vscode.l10n.t("Extension information"), "extensions", [
        detail(vscode.l10n.t("Version"), extension.version, "versions"),
        detail(vscode.l10n.t("Developer"), extension.developer, "account"),
        detail(vscode.l10n.t("License"), extension.license, "law"),
        detail("VS Code", extension.vscodeVersion, "code"),
        detail("Node", extension.nodeVersion, "server-process"),
        detail(
          vscode.l10n.t("Host"),
          `${extension.platform} ${extension.architecture} · ${extension.remoteName ?? vscode.l10n.t("local")} · ${diagnosticLabel(extension.extensionMode)}`,
          "remote",
        ),
      ], vscode.TreeItemCollapsibleState.Collapsed),
      group(
        `${engineLabel}: ${sourceIndex?.needsRebuild ? vscode.l10n.t("Rebuild needed") :
          sourceIndex?.needsConsent ? vscode.l10n.t("No index built") : waiting ? waitingLabel(waiting) : diagnosticLabel(state)}`,
        waiting ? "clock" : state === "ready"
          ? "pass-filled"
          : state === "failed"
            ? "error"
            : "sync",
        this.engine === "builtin"
          ? [
              detail(vscode.l10n.t("Analysis"), vscode.l10n.t("Bundled C/C++ syntax index; no external language service"), "database"),
              detail(vscode.l10n.t("Native editor features"), external.length
                ? vscode.l10n.t("Paused for {providers}. C Insight views still use the Built-in Index.", { providers: external.join(", ") })
                : vscode.l10n.t("Enabled"), "code"),
              ...(this.analysis.setup?.actions.map(action =>
                actionDetail(action.label, "", "arrow-right", action.command)) ?? []),
              ...(builtinProgress ? [detail(vscode.l10n.t("Index progress"),
                [builtinProgress.title, ...builtinProgress.details].join(" · "), "sync")] : []),
              ...timingLines(sourceIndex?.timings).map(line => detail(vscode.l10n.t("Index timing"), line, "watch")),
              detail(vscode.l10n.t("Files"), String(sourceIndex?.files ?? 0), "files"),
              detail(vscode.l10n.t("Symbols"), String(sourceIndex?.symbols ?? 0), "symbol-method"),
              detail(vscode.l10n.t("Occurrences"), String(sourceIndex?.occurrences ?? 0), "references"),
              detail(vscode.l10n.t("Parsed / reused"), `${counts?.parsed ?? 0} / ${counts?.reused ?? 0}`, "sync"),
              ...builtinFileNodes(sourceIndex, this.analysis.indexDiagnostics),
              detail(vscode.l10n.t("Source encodings"), Object.entries(sourceIndex?.encodings ?? {}).map(([encoding, count]) => `${encoding}: ${count}`).join(", ") || "—", "symbol-text"),
              detail(vscode.l10n.t("Guessed / configured fallback"), `${sourceIndex?.guessedFiles ?? 0} / ${sourceIndex?.encodingFallbacks ?? 0}`, "info"),
              detail(vscode.l10n.t("GB18030 fallback / manually decoded"), `${sourceIndex?.gb18030Files ?? 0} / ${sourceIndex?.manualEncodingFiles ?? 0}`, "info"),
              detail(vscode.l10n.t("Syntax recovery files"), String(sourceIndex?.parseErrorFiles ?? 0), "info"),
              detail(vscode.l10n.t("Update / checked files"), `${diagnosticLabel(sourceIndex?.progress?.operation ?? sourceIndex?.updateMode ?? "idle")} / ${checked ?? 0}`, "sync"),
              detail(vscode.l10n.t("Committed generation / available"), `${sourceIndex?.generation ?? 0} / ${sourceIndex?.available ? vscode.l10n.t("Yes") : vscode.l10n.t("No")}`, "database"),
              detail(vscode.l10n.t("Background update"), backgroundState, "sync"),
              ...(sourceIndex?.heap ? [detail(vscode.l10n.t("Built-in Index"), heapLabel(sourceIndex.heap), "info")] : []),
              ...(sourceIndex?.protection && !sourceIndex.workerFailed ? [actionDetail(vscode.l10n.t("Review Index Protection"),
                protectionMessage(vscode.l10n, sourceIndex.protection) + " · " + sourceIndex.protection.operation, "warning", "cInsight.setup")] : []),
              ...(sourceIndex?.updateError ? [detail(vscode.l10n.t("Update error"), sourceIndex.updateError, "warning")] : []),
              detail(vscode.l10n.t("Cache"), sourceIndex?.persistence === "pending" ? vscode.l10n.t("Pending") : sourceIndex?.persistence === "saving" ? vscode.l10n.t("Saving") : sourceIndex?.cacheSaved ? vscode.l10n.t("Saved") : sourceIndex?.cacheLoaded ? vscode.l10n.t("Loaded") : vscode.l10n.t("Not loaded"), "database"),
              detail(vscode.l10n.t("Cache storage"), sourceIndex?.cacheMode === "project" ? vscode.l10n.t("Project directory") : vscode.l10n.t("Memory only"), "database"),
              ...(sourceIndex?.cacheFile ? [detail(vscode.l10n.t("Cache file"), sourceIndex.cacheFile, "file")] : []),
              ...(sourceIndex?.cacheWarning ? [detail(vscode.l10n.t("Cache warning"), cacheWarningMessage(vscode.l10n, sourceIndex.cacheWarning), "warning")] : []),
              ...(sourceIndex?.detail ? [detail(vscode.l10n.t("Details"), sourceIndex.skipped
                ? vscode.l10n.t("Some source files were skipped; check skip reasons, source encoding and size budgets.")
                : sourceIndex.detail, "info")] : []),
              ...sourceIndex?.workerFailed ? [actionDetail(vscode.l10n.t("Review Options"), vscode.l10n.t("The Built-in Index is unavailable."), "warning", "cInsight.setup")] : [
                ...sourceIndex?.needsConsent ? [] : [actionDetail(vscode.l10n.t("Update Built-in Index"), vscode.l10n.t("Recheck workspace files and reuse unchanged models"), "sync", "cInsight.builtin.updateIndex")],
                actionDetail(vscode.l10n.t("Force Rebuild Built-in Index…"), vscode.l10n.t("Reparse all included files without reusing disk models"), "database", "cInsight.builtin.rebuildIndex"),
              ],
            ]
          : this.engine === "microsoft"
          ? [
              detail(vscode.l10n.t("Extension"), "ms-vscode.cpptools", "extensions"),
              detail(
                vscode.l10n.t("Provider status"),
                diagnosticLabel(microsoftStatus?.state ?? "unavailable"),
                microsoftStatus?.state === "verified"
                  ? "pass"
                  : microsoftStatus?.state === "ambiguous"
                    ? "warning"
                    : "error",
              ),
              detail(
                "C_Cpp.intelliSenseEngine",
                microsoftStatus?.intelliSenseEngine ?? vscode.l10n.t("Unknown"),
                microsoftStatus?.intelliSenseEngine === "default"
                  ? "pass"
                  : "error",
              ),
              detail(
                vscode.l10n.t("Known Provider conflicts"),
                microsoftStatus?.conflicts.join(", ") || vscode.l10n.t("None active"),
                microsoftStatus?.conflicts.length ? "warning" : "pass",
              ),
              detail(
                vscode.l10n.t("Status evidence"),
                microsoftStatus?.detail ?? vscode.l10n.t("Microsoft C/C++ status unavailable"),
                "info",
              ),
              detail(
                vscode.l10n.t("Index progress"),
                vscode.l10n.t("Managed by Microsoft C/C++; not exposed through the public Provider API"),
                "info",
              ),
              detail(
                vscode.l10n.t("Callers mode"),
                diagnosticLabel(callersMode),
                "shield",
              ),
              ...(callersMode === "references" && callerEvidence
                ? [
                    group(
                      vscode.l10n.t("Callers evidence (loaded nodes)"),
                      "references",
                      [
                        detail(vscode.l10n.t("Queried nodes"), String(callerEvidence.queriedNodes), "list-tree"),
                        detail(vscode.l10n.t("References"), String(callerEvidence.references), "references"),
                        detail(vscode.l10n.t("Mapped references"), String(callerEvidence.mappedReferences), "pass"),
                        detail(vscode.l10n.t("Unmapped references"), String(callerEvidence.unmappedReferences), callerEvidence.unmappedReferences > 0 ? "warning" : "pass"),
                        detail(vscode.l10n.t("Caller functions"), String(callerEvidence.callerFunctions), "symbol-method"),
                      ],
                      vscode.TreeItemCollapsibleState.Collapsed,
                    ),
                  ]
                : []),
              ...(calleeEvidence
                ? [
                    group(
                      vscode.l10n.t("Callees evidence (loaded nodes)"),
                      "type-hierarchy-sub",
                      [
                        detail(vscode.l10n.t("Queried nodes"), String(calleeEvidence.queriedNodes), "list-tree"),
                        detail(vscode.l10n.t("Successful"), String(calleeEvidence.successful), "pass"),
                        detail(vscode.l10n.t("Failed"), String(calleeEvidence.failed), calleeEvidence.failed > 0 ? "error" : "pass"),
                        detail(vscode.l10n.t("Cancelled"), String(calleeEvidence.cancelled), calleeEvidence.cancelled > 0 ? "circle-slash" : "pass"),
                        detail(vscode.l10n.t("Empty results"), String(calleeEvidence.empty), "circle-outline"),
                        detail(vscode.l10n.t("Callee functions"), String(calleeEvidence.callees), "symbol-method"),
                        detail(vscode.l10n.t("Average duration"), `${Math.round(calleeEvidence.averageDurationMs)} ms`, "dashboard"),
                        detail(vscode.l10n.t("Maximum duration"), `${Math.round(calleeEvidence.maximumDurationMs)} ms`, "clock"),
                      ],
                      vscode.TreeItemCollapsibleState.Collapsed,
                    ),
                  ]
                : []),
              ...(microsoftNavigationEvidence.length > 0
                ? [
                    group(
                      vscode.l10n.t("References and Code Preview evidence"),
                      "preview",
                      microsoftNavigationEvidence.map(([name, value]) =>
                        detail(
                          name.replace(/^microsoft\.(?:navigation|preview)\./, ""),
                          String(value),
                          name.endsWith(".failed") || name.endsWith("postProcessingFailed")
                            ? "error"
                            : name.endsWith(".timeout") || name.endsWith(".empty") || name.endsWith("lexicalFallback")
                              ? "warning"
                              : "pass",
                        ),
                      ),
                      vscode.TreeItemCollapsibleState.Collapsed,
                    ),
                  ]
                : []),
            ]
          : [
          actionDetail(vscode.l10n.t("Show clangd Log"), "C Insight: clangd", "output", "cInsight.diagnostics.showClangdLog"),
          detail(
            vscode.l10n.t("Executable"),
            installation?.command || config.clangdPath || vscode.l10n.t("Auto-detect"),
            "terminal",
          ),
          detail(
            vscode.l10n.t("Version"),
            installation?.version ?? vscode.l10n.t("Not located yet"),
            "versions",
          ),
            ],
      ),
      ...(this.engine === "clangd"
        ? [indexProgressNode(this.manager.currentIndexProgress)]
        : []),
      ...(this.colorDiagnostics ? [this.colorDiagnostics] : []),
      group(
        this.engine === "builtin" ? vscode.l10n.t("Compilation database: not used") : databasePath
          ? vscode.l10n.t("Compilation database: found")
          : vscode.l10n.t("Compilation database: missing"),
        this.engine === "builtin" ? "info" : databasePath ? "database" : "warning",
        [
          ...(this.engine === "builtin" ? [] : databasePath
            ? [
                actionDetail(
                  vscode.l10n.t("Path"),
                  vscode.workspace.asRelativePath(databasePath),
                  "file-code",
                  "vscode.open",
                  [vscode.Uri.file(databasePath)],
                ),
              ]
            : [
                detail(
                  vscode.l10n.t("Path"),
                  config.compileCommandsDir
                    ? vscode.l10n.t("Configured file not found: {path}", { path: path.join(config.compileCommandsDir, "compile_commands.json") })
                    : vscode.l10n.t("No compile_commands.json found in the workspace or common build directories"),
                  "warning",
                ),
              ]),
          ...(this.engine === "clangd" ? [
                actionDetail(
                  vscode.l10n.t("Select compilation database…"),
                  vscode.l10n.t("Choose compile_commands.json"),
                  "database",
                  "cInsight.diagnostics.selectCompilationDatabase",
                ),
              ] : []),
          ...(databasePath && !database
            ? [
                detail(
                  vscode.l10n.t("Read error"),
                  databaseError ? `${vscode.l10n.t("Cannot read compile_commands.json")}: ${databaseError}`
                    : vscode.l10n.t("compile_commands.json could not be parsed"),
                  "error",
                ),
              ]
            : []),
          ...(database
            ? [
                detail(
                  vscode.l10n.t("Entries"),
                  String(database.entries.size),
                  "list-unordered",
                ),
              ]
            : []),
          ...(databaseSelection
            ? [
                detail(
                  vscode.l10n.t("Source"),
                  diagnosticLabel(databaseSelection.source),
                  databaseSelection.source === "configured"
                    ? "settings-gear"
                    : "search",
                ),
              ]
            : []),
        ],
      ),
    ];

    if (document && this.engine !== "builtin") {
      const command = inspectedEntry
        ? compilationCommand(inspectedEntry)
        : undefined;
      const isSource = /\.(?:c|cc|cpp|cxx|m|mm)$/i.test(document.uri.fsPath);
      const commandSummary = inspectedEntry
        ? analyzeCompileCommand(inspectedEntry)
        : undefined;
      roots.push(
        group(
          vscode.l10n.t("Current file: {name}", { name: path.basename(document.uri.fsPath) }),
          entry || !isSource ? "file-code" : "warning",
          [
            detail(
              vscode.l10n.t("Path"),
              vscode.workspace.asRelativePath(document.uri),
              "file",
            ),
            ...(entry
              ? [
                  detail(vscode.l10n.t("Working directory"), entry.directory, "folder"),
                  detail(
                    vscode.l10n.t("Compile command"),
                    command ?? vscode.l10n.t("Entry has no command or arguments"),
                    command ? "terminal" : "warning",
                  ),
                ]
              : [
                  detail(
                    vscode.l10n.t("Compile command"),
                    this.engine === "microsoft" && isSource
                      ? vscode.l10n.t("No exact entry for this source file; Microsoft C/C++ uses its base C_Cpp.default.* or c_cpp_properties.json configuration")
                      : isSource
                      ? vscode.l10n.t("No entry for this source file; clangd is using fallback flags")
                      : inferredEntry
                        ? vscode.l10n.t("Header command is inferred by clangd; the candidate below is diagnostic guidance, not a confirmed clangd choice")
                        : vscode.l10n.t("Header commands are inferred by clangd from a related source file"),
                    isSource ? "warning" : "info",
                  ),
                  ...(this.engine === "microsoft"
                    ? [
                        actionDetail(
                          vscode.l10n.t("Microsoft base configuration"),
                          vscode.l10n.t("Open C/C++ settings"),
                          "settings-gear",
                          "workbench.action.openSettings",
                          ["C_Cpp.default"],
                        ),
                      ]
                    : [
                        actionDetail(
                          vscode.l10n.t("Fallback flags"),
                          config.fallbackFlags.join(" ") || vscode.l10n.t("None"),
                          "settings-gear",
                          "workbench.action.openSettings",
                          ["cInsight.fallbackFlags"],
                        ),
                      ]),
                  ...(inferredEntry
                    ? [
                        actionDetail(
                          vscode.l10n.t("Candidate source"),
                          vscode.workspace.asRelativePath(
                            inferredEntry.file,
                          ),
                          "file-code",
                          "vscode.open",
                          [vscode.Uri.file(inferredEntry.file)],
                        ),
                        detail(
                          vscode.l10n.t("Candidate command"),
                          command ?? vscode.l10n.t("Entry has no command or arguments"),
                          command ? "terminal" : "warning",
                        ),
                      ]
                    : []),
                ]),
            ...(commandSummary
              ? [compileCommandGroup(commandSummary)]
              : []),
          ],
        ),
      );
    } else {
      roots.push(
        group(vscode.l10n.t("Current file: no active C/C++ editor"), "info", [
          detail(
            vscode.l10n.t("Status"),
            vscode.l10n.t("Open a C or C++ file to inspect its compile command"),
            "info",
          ),
        ]),
      );
    }

    roots.push(...diagnostics.nodes);
    const scheduler = this.analysis.requestSchedulerStats();
    const timing = this.analysis.requestTimingStats();
    const runtime = runtimeDiagnostics.snapshot();
    const runtimeLimits = configuredRuntimeLimits();
    roots.push(
      group(vscode.l10n.t("Runtime performance"), "pulse", [
        detail(
          vscode.l10n.t("Semantic request queue"),
          vscode.l10n.t("{active} active · {queued} queued · peak {peak}", {
            active: scheduler.active, queued: scheduler.queued, peak: scheduler.peakActive,
          }),
          scheduler.queued > 0 ? "clock" : "pass",
        ),
        detail(
          vscode.l10n.t("Request outcomes"),
          vscode.l10n.t("{completed} completed · {failed} failed · {coalesced} coalesced · {cancelled} cancelled before start", {
            completed: scheduler.completed, failed: scheduler.failed, coalesced: scheduler.coalesced, cancelled: scheduler.cancelledBeforeStart,
          }),
          scheduler.failed > 0 ? "warning" : "pass",
        ),
        detail(
          vscode.l10n.t("Request latency"),
          vscode.l10n.t("{average} ms average · {maximum} ms maximum · {slow} slow", {
            average: timing.measured === 0 ? 0 : Math.round(timing.totalDurationMs / timing.measured),
            maximum: Math.round(timing.maximumDurationMs), slow: timing.slow,
          }),
          timing.slow > 0 ? "warning" : "dashboard",
        ),
        ...(timing.last
          ? [
              detail(
                vscode.l10n.t("Last semantic request"),
                `${timing.last.method} · ${diagnosticLabel(timing.last.outcome)} · ${Math.round(timing.last.durationMs)} ms` +
                  (timing.last.providerActivationDurationMs === undefined ? "" : " · " + vscode.l10n.t("Provider activation {time} ms", { time: Math.round(timing.last.providerActivationDurationMs) })),
                timing.last.outcome === "failed"
                  ? "error"
                  : timing.last.outcome === "cancelled"
                    ? "circle-slash"
                    : "pulse",
              ),
            ]
          : []),
        ...(timing.lastSlowMethod
          ? [
              detail(
                vscode.l10n.t("Last slow request"),
                `${timing.lastSlowMethod} · ${Math.round(timing.lastSlowDurationMs ?? 0)} ms`,
                "clock",
              ),
            ]
          : []),
        group(
          vscode.l10n.t("Semantic requests by method"),
          "list-tree",
          Object.entries(timing.byMethod).map(([method, value]) =>
            detail(
              method,
              vscode.l10n.t("{total} requests · {average} ms average · {maximum} ms maximum · {failed} failed · {cancelled} cancelled", {
                total: value.measured, average: Math.round(value.averageDurationMs), maximum: Math.round(value.maximumDurationMs),
                failed: value.failed, cancelled: value.cancelled,
              }),
              value.failed > 0 ? "warning" : "dashboard",
            ),
          ),
          vscode.TreeItemCollapsibleState.Collapsed,
        ),
        ...Object.entries(runtime.counters).map(([name, value]) =>
          detail(diagnosticLabel(name), String(value), "warning"),
        ),
        ...Object.entries(runtime.gauges).map(([name, value]) =>
          detail(diagnosticLabel(name), String(value), "database"),
        ),
        group(
          vscode.l10n.t("Configured resource limits"),
          "settings-gear",
          Object.entries(runtimeLimits).map(([name, value]) =>
            detail(diagnosticLabel(name), String(value), "symbol-number"),
          ),
          vscode.TreeItemCollapsibleState.Collapsed,
        ),
      ]),
    );
    const progress = this.manager.currentIndexProgress;
    const report: ProjectDiagnosticsReport = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      workspaceTrusted: vscode.workspace.isTrusted,
      analysisEngine: this.engine,
      sourceIndex,
      microsoftProvider: microsoftStatus,
      microsoftCallers:
        this.engine === "microsoft" && callerEvidence
          ? { mode: callersMode, ...callerEvidence }
          : undefined,
      microsoftCallees:
        this.engine === "microsoft" ? calleeEvidence : undefined,
      extension,
      clangd: {
        state,
        executable:
          this.engine === "builtin" ? "not used" : this.engine === "microsoft"
            ? "ms-vscode.cpptools"
            : installation?.command || config.clangdPath || "Auto-detect",
        version:
          this.engine === "microsoft"
            ? vscode.extensions.getExtension("ms-vscode.cpptools")?.packageJSON
                .version
            : installation?.version,
        indexStatus:
          this.engine === "builtin" ? sourceIndex?.state ?? "idle" : this.engine === "microsoft" ? "not-exposed" : progress.status,
        indexProgress:
          this.engine === "builtin" ? builtinProgress?.title :
          progress.completed !== undefined && progress.total !== undefined
            ? `${progress.completed} / ${progress.total} files`
            : progress.message,
      },
      compilationDatabase: {
        path: databasePath,
        source: databaseSelection?.source,
        entries: database?.entries.size,
        error: databaseError,
      },
      currentFile: document && this.engine !== "builtin"
        ? {
            path: document.uri.fsPath,
            kind: currentIsSource ? "source" : "header",
            commandSource: entry
              ? "direct"
              : inferredEntry
                ? "inferred-candidate"
                : "fallback",
            workingDirectory: inspectedEntry?.directory,
            compileCommand: inspectedEntry
              ? compilationCommand(inspectedEntry)
              : undefined,
            command: inspectedEntry
              ? analyzeCompileCommand(inspectedEntry)
              : undefined,
            inferredFrom: inferredEntry?.file,
            fallbackFlags: entry || inferredEntry
              ? undefined
              : [...config.fallbackFlags],
          }
        : undefined,
      diagnostics: {
        ...diagnostics.counts,
        currentFileMessages: diagnostics.current.map((diagnostic) => ({
          line: diagnostic.range.start.line + 1,
          severity: diagnosticSeverityLabel(diagnostic.severity),
          message: diagnostic.message,
        })),
      },
      runtime: {
        scheduler,
        requests: {
          measured: timing.measured,
          averageDurationMs:
            timing.measured === 0 ? 0 : timing.totalDurationMs / timing.measured,
          maximumDurationMs: timing.maximumDurationMs,
          slow: timing.slow,
          lastSlowMethod: timing.lastSlowMethod,
          lastSlowDurationMs: timing.lastSlowDurationMs,
          failed: timing.failed,
          cancelled: timing.cancelled,
          providerActivationDurationMs: timing.providerActivationDurationMs,
          last: timing.last,
          byMethod: timing.byMethod,
        },
        counters: runtime.counters,
        gauges: runtime.gauges,
        limits: runtimeLimits,
      },
    };
    return { roots, reliability, report, database: { path: databasePath, digest: database?.digest } };
  }

  private async latestReport(): Promise<ProjectDiagnosticsReport> {
    await this.refresh();
    if (!this.report) {
      throw new Error(vscode.l10n.t("Project diagnostics are not available."));
    }
    return this.report;
  }

  private async latestExportReport(): Promise<ProjectDiagnosticsReport> {
    const report = await this.latestReport();
    const redaction = vscode.workspace
      .getConfiguration("cInsight.diagnostics")
      .get<DiagnosticsReportRedaction>("reportRedaction", "none");
    return redactProjectDiagnosticsReport(report, redaction);
  }

  private async loadDatabase(
    selection: CompilationDatabaseSelection,
    event?: Trace,
  ): Promise<CachedDatabase> {
    const databasePath = selection.path;
    const metadata = await stat(databasePath);
    if (
      this.cachedDatabase?.path === databasePath &&
      this.cachedDatabase.ctimeMs === metadata.ctimeMs &&
      this.cachedDatabase.mtimeMs === metadata.mtimeMs
    ) {
      this.databaseLog?.observe(selection, event);
      return this.cachedDatabase;
    }
    let text: string;
    if (this.databaseLog?.enabled) {
      const bytes = await readFile(databasePath);
      text = bytes.toString("utf8");
      this.databaseLog.observe(selection, event, {bytes, mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs});
    } else text = await readFile(databasePath, "utf8");
    const parsed = JSON.parse(text) as CompilationDatabaseEntry[];
    const digest = this.engine === "clangd" && Array.isArray(parsed) ? commandDigest(parsed) : undefined;
    if (!Array.isArray(parsed) || (this.engine === "clangd" && !digest)) {
      throw new SyntaxError(vscode.l10n.t("Expected an array of compile commands with file, directory and command or arguments."));
    }
    const entries = new Map<string, CompilationDatabaseEntry>();
    for (const entry of parsed) {
      if (!entry.file || !entry.directory) {
        continue;
      }
      const file = path.isAbsolute(entry.file)
        ? entry.file
        : path.resolve(entry.directory, entry.file);
      entries.set(normalizeFile(file), entry);
    }
    this.cachedDatabase = {
      path: databasePath,
      mtimeMs: metadata.mtimeMs,
      ctimeMs: metadata.ctimeMs,
      digest,
      entries,
    };
    return this.cachedDatabase;
  }
}

function indexProgressNode(
  progress: ClangdManager["currentIndexProgress"],
): TreeNode {
  const label =
    progress.status === "disabled"
      ? vscode.l10n.t("Background index: disabled")
      : progress.status === "indexing"
        ? vscode.l10n.t("Background index: indexing") + (progress.percentage === undefined ? "" : ` ${Math.round(progress.percentage)}%`)
        : vscode.l10n.t("Background index: idle");
  const count =
    progress.completed !== undefined && progress.total !== undefined
      ? vscode.l10n.t("{completed} / {total} files", { completed: progress.completed, total: progress.total })
      : progress.message ?? vscode.l10n.t("No active indexing work");
  return group(
    label,
    progress.status === "disabled"
      ? "circle-slash"
      : progress.status === "indexing"
        ? "sync~spin"
        : "pass-filled",
    [
      detail(vscode.l10n.t("Progress"), count, "graph"),
      detail(
        vscode.l10n.t("Last update"),
        new Date(progress.updatedAt).toLocaleTimeString(),
        "history",
      ),
      actionDetail(
        vscode.l10n.t("Restart clangd"),
        vscode.l10n.t("Restart the clangd process and resume background indexing"),
        "sync",
        "cInsight.restartClangd",
      ),
    ],
  );
}

function diagnosticNodes(document?: vscode.TextDocument): {
  nodes: TreeNode[];
  counts: ReturnType<typeof emptyDiagnosticCounts>;
  current: vscode.Diagnostic[];
} {
  const counts = emptyDiagnosticCounts();
  const current: vscode.Diagnostic[] = [];
  for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
    for (const diagnostic of diagnostics) {
      if (
        diagnostic.source &&
        !/clang|c\/c\+\+/i.test(diagnostic.source)
      ) {
        continue;
      }
      switch (diagnostic.severity) {
        case vscode.DiagnosticSeverity.Error:
          counts.errors += 1;
          break;
        case vscode.DiagnosticSeverity.Warning:
          counts.warnings += 1;
          break;
        case vscode.DiagnosticSeverity.Information:
          counts.information += 1;
          break;
        case vscode.DiagnosticSeverity.Hint:
          counts.hints += 1;
          break;
      }
      if (isMissingInclude(diagnostic.message)) {
        counts.missingIncludes += 1;
      }
      if (document && uri.toString() === document.uri.toString()) {
        current.push(diagnostic);
      }
    }
  }
  const problemCount =
    counts.errors + counts.warnings + counts.information + counts.hints;
  return {
    nodes: [group(
      problemCount === 0
        ? vscode.l10n.t("Language diagnostics: no problems")
        : vscode.l10n.t("Language diagnostics: {errors} errors, {warnings} warnings", { errors: counts.errors, warnings: counts.warnings }),
      counts.errors > 0 ? "error" : counts.warnings > 0 ? "warning" : "pass",
      [
        detail(vscode.l10n.t("Errors"), String(counts.errors), "error"),
        detail(vscode.l10n.t("Warnings"), String(counts.warnings), "warning"),
        detail(
          vscode.l10n.t("Missing includes"),
          String(counts.missingIncludes),
          counts.missingIncludes > 0 ? "warning" : "pass",
        ),
        ...(current.length > 0
          ? current.slice(0, 20).map((diagnostic) =>
              diagnosticDetail(document!, diagnostic),
            )
          : [
              detail(
                vscode.l10n.t("Current file"),
                vscode.l10n.t("No language diagnostics"),
                "pass",
              ),
            ]),
      ],
    )],
    counts,
    current,
  };
}

function compileCommandGroup(
  summary: ReturnType<typeof analyzeCompileCommand>,
): TreeNode {
  const allIncludePaths = [
    ...summary.quoteIncludePaths.map((value) => vscode.l10n.t("quote: {path}", { path: value })),
    ...summary.includePaths.map((value) => vscode.l10n.t("user: {path}", { path: value })),
    ...summary.systemIncludePaths.map((value) => vscode.l10n.t("system: {path}", { path: value })),
  ];
  return group(vscode.l10n.t("Compile command breakdown"), "list-tree", [
    detail(vscode.l10n.t("Compiler"), summary.compiler ?? vscode.l10n.t("Unknown"), "terminal"),
    detail(vscode.l10n.t("Language"), summary.language ?? vscode.l10n.t("Compiler default"), "symbol-key"),
    detail(vscode.l10n.t("Standard"), summary.standard ?? vscode.l10n.t("Compiler default"), "symbol-enum"),
    group(
      vscode.l10n.t("Include paths: {count}", { count: allIncludePaths.length }),
      "folder-library",
      allIncludePaths.length > 0
        ? allIncludePaths.map((value) => detail(vscode.l10n.t("Path"), value, "folder"))
        : [detail(vscode.l10n.t("Paths"), vscode.l10n.t("None explicitly configured"), "info")],
      vscode.TreeItemCollapsibleState.Collapsed,
    ),
    group(
      vscode.l10n.t("Defines: {count}", { count: summary.defines.length }),
      "symbol-constant",
      summary.defines.length > 0
        ? summary.defines.map((value) => detail(vscode.l10n.t("Define"), value, "symbol-constant"))
        : [detail(vscode.l10n.t("Defines"), vscode.l10n.t("None"), "info")],
      vscode.TreeItemCollapsibleState.Collapsed,
    ),
    group(
      vscode.l10n.t("Forced includes: {count}", { count: summary.forcedIncludes.length }),
      "files",
      summary.forcedIncludes.length > 0
        ? summary.forcedIncludes.map((value) =>
            detail(vscode.l10n.t("Include"), value, "file-code"),
          )
        : [detail(vscode.l10n.t("Forced includes"), vscode.l10n.t("None"), "info")],
      vscode.TreeItemCollapsibleState.Collapsed,
    ),
    group(
      vscode.l10n.t("Response files: {count}", { count: summary.responseFiles.length }),
      "file",
      summary.responseFiles.length > 0
        ? summary.responseFiles.map((value) =>
            detail(vscode.l10n.t("Response file"), value, "file"),
          )
        : [detail(vscode.l10n.t("Response files"), vscode.l10n.t("None"), "info")],
      vscode.TreeItemCollapsibleState.Collapsed,
    ),
  ], vscode.TreeItemCollapsibleState.Collapsed);
}

function inferHeaderEntry(
  database: CachedDatabase | undefined,
  header: string,
): { file: string; entry: CompilationDatabaseEntry } | undefined {
  if (!database) {
    return undefined;
  }
  const directory = path.dirname(normalizeFile(header));
  const stem = path.basename(header, path.extname(header)).toLowerCase();
  const candidates = [...database.entries.entries()].filter(([file]) =>
    file.startsWith(`${directory}${path.sep}`),
  );
  const candidate =
    candidates.find(
      ([file]) =>
        path.basename(file, path.extname(file)).toLowerCase() === stem,
    ) ??
    candidates[0];
  return candidate ? { file: candidate[0], entry: candidate[1] } : undefined;
}

function diagnosticSeverityLabel(
  severity: vscode.DiagnosticSeverity,
): string {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return "error";
    case vscode.DiagnosticSeverity.Warning:
      return "warning";
    case vscode.DiagnosticSeverity.Information:
      return "information";
    case vscode.DiagnosticSeverity.Hint:
      return "hint";
  }
}

function group(
  label: string,
  icon: string,
  children: TreeNode[],
  collapsibleState = vscode.TreeItemCollapsibleState.Expanded,
): TreeNode {
  return {
    label,
    icon: new vscode.ThemeIcon(icon),
    collapsibleState,
    children,
  };
}

function detail(label: string, value: string, icon: string): TreeNode {
  return {
    label,
    description: value,
    tooltip: value,
    icon: new vscode.ThemeIcon(icon),
  };
}

function actionDetail(
  label: string,
  value: string,
  icon: string,
  command: string,
  args: unknown[] = [],
): TreeNode {
  return {
    ...detail(label, value, icon),
    command: { command, title: label, arguments: args },
  };
}

function diagnosticDetail(
  document: vscode.TextDocument,
  diagnostic: vscode.Diagnostic,
): TreeNode {
  const node: TreeNode = {
    ...detail(
      vscode.l10n.t("Line {line}", { line: diagnostic.range.start.line + 1 }),
      diagnostic.message,
      diagnostic.severity === vscode.DiagnosticSeverity.Error
        ? "error"
        : "warning",
    ),
    location: {
      uri: document.uri,
      range: diagnostic.range,
    },
    previewMode: "reference",
    previewTitle: diagnostic.message,
    contextValue: "diagnosticLocation",
  };
  return node;
}

function normalizeFile(file: string): string {
  const normalized = path.normalize(file);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

// Translate only the view. Keep raw status values and counter IDs in diagnostics exports.
function diagnosticLabel(name: string): string {
  switch (name) {
    case "production": return vscode.l10n.t("production");
    case "development": return vscode.l10n.t("development");
    case "test": return vscode.l10n.t("test");
    case "idle": return vscode.l10n.t("idle");
    case "ready": return vscode.l10n.t("ready");
    case "stopped": return vscode.l10n.t("stopped");
    case "locating": return vscode.l10n.t("locating");
    case "starting": return vscode.l10n.t("starting");
    case "restarting": return vscode.l10n.t("restarting");
    case "indexing": return vscode.l10n.t("indexing");
    case "failed": return vscode.l10n.t("failed");
    case "completed": return vscode.l10n.t("completed");
    case "cancelled": return vscode.l10n.t("cancelled");
    case "verified": return vscode.l10n.t("verified");
    case "unavailable": return vscode.l10n.t("unavailable");
    case "ambiguous": return vscode.l10n.t("ambiguous");
    case "disabled": return vscode.l10n.t("disabled");
    case "references": return vscode.l10n.t("references");
    case "native": return vscode.l10n.t("native");
    case "configured": return vscode.l10n.t("configured");
    case "workspace root": return vscode.l10n.t("workspace root");
    case "common build directory": return vscode.l10n.t("common build directory");
    case "workspace search": return vscode.l10n.t("workspace search");
    case "full": return vscode.l10n.t("full");
    case "check": return vscode.l10n.t("check");
    case "build": return vscode.l10n.t("build");
    case "rebuild": return vscode.l10n.t("rebuild");
    case "incremental": return vscode.l10n.t("incremental");
    case "encoding": return vscode.l10n.t("encoding");
    case "binary": return vscode.l10n.t("binary");
    case "size": return vscode.l10n.t("size");
    case "read": return vscode.l10n.t("read");
    case "budget": return vscode.l10n.t("budget");
    case "parse": return vscode.l10n.t("parse");
    case "limits.references.display": return vscode.l10n.t("References display-limit hits");
    case "limits.references.bulkOutput": return vscode.l10n.t("References bulk-output limit hits");
    case "limits.references.omittedRecords": return vscode.l10n.t("References records omitted");
    case "limits.export.maximumMegabytes": return vscode.l10n.t("Oversized exports rejected");
    case "cache.references.highlightEvictions": return vscode.l10n.t("Highlight cache evictions");
    case "cache.references.parameterEvictions": return vscode.l10n.t("Parameter cache evictions");
    case "cache.references.highlights": return vscode.l10n.t("Highlight cache entries");
    case "cache.references.parameters": return vscode.l10n.t("Parameter cache entries");
    case "navigation.editRefreshSuppressed": return vscode.l10n.t("Edit-driven navigation refreshes suppressed");
    case "navigation.editAutomaticRefreshSuppressed": return vscode.l10n.t("Automatic refreshes blocked after editing");
    case "navigation.cursor.editSelectionSuppressed": return vscode.l10n.t("Edit-induced selection events suppressed");
    case "navigation.cursor.sameTargetSuppressed": return vscode.l10n.t("Same lexical-target refreshes suppressed");
    case "navigation.cursor.noTargetSuppressed": return vscode.l10n.t("Whitespace or known-empty refreshes suppressed");
    case "navigation.preview.staleContextSuppressed": return vscode.l10n.t("Stale context preview writes suppressed");
    case "analysis.maximumConcurrentRequests": return vscode.l10n.t("Semantic request concurrency");
    case "analysis.maximumBackgroundRequests": return vscode.l10n.t("Background request concurrency");
    case "references.maximumDisplayedResults": return vscode.l10n.t("References displayed results");
    case "references.detailRequestCacheSize": return vscode.l10n.t("References detail cache entries");
    case "export.maximumResults": return vscode.l10n.t("References bulk-output records");
    case "export.maximumMegabytes": return vscode.l10n.t("Export encoded size (MiB)");
    default: return name;
  }
}

function configuredRuntimeLimits(): Record<string, number> {
  const analysis = vscode.workspace.getConfiguration("cInsight.analysis");
  const references = vscode.workspace.getConfiguration("cInsight.references");
  const exportConfig = vscode.workspace.getConfiguration("cInsight.export");
  return {
    "analysis.maximumConcurrentRequests": analysis.get<number>(
      "maximumConcurrentRequests",
      8,
    ),
    "analysis.maximumBackgroundRequests": analysis.get<number>(
      "maximumBackgroundRequests",
      2,
    ),
    "references.maximumDisplayedResults": references.get<number>(
      "maximumDisplayedResults",
      10_000,
    ),
    "references.detailRequestCacheSize": references.get<number>(
      "detailRequestCacheSize",
      2_000,
    ),
    "export.maximumResults": exportConfig.get<number>(
      "maximumResults",
      50_000,
    ),
    "export.maximumMegabytes": exportConfig.get<number>(
      "maximumMegabytes",
      64,
    ),
  };
}

function extensionInformation(
  context: vscode.ExtensionContext,
): NonNullable<ProjectDiagnosticsReport["extension"]> {
  const manifest = context.extension.packageJSON as {
    displayName?: string;
    name?: string;
    version?: string;
    author?: string | { name?: string };
    license?: string;
  };
  const developer =
    typeof manifest.author === "string"
      ? manifest.author
      : manifest.author?.name ?? "H9elix";
  const extensionModes: Record<number, string> = {
    [vscode.ExtensionMode.Production]: "production",
    [vscode.ExtensionMode.Development]: "development",
    [vscode.ExtensionMode.Test]: "test",
  };
  return {
    name: manifest.displayName ?? manifest.name ?? "C Insight",
    version: manifest.version ?? "unknown",
    developer,
    license: manifest.license ?? "MIT",
    vscodeVersion: vscode.version,
    nodeVersion: process.versions.node,
    platform: process.platform,
    architecture: process.arch,
    remoteName: vscode.env.remoteName,
    extensionMode: extensionModes[context.extensionMode] ?? "unknown",
  };
}
