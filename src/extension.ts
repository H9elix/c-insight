import { DatabaseLog } from "./diagnostics/databaseLog";
import { InsightLogger, installLogger, logger, logLevel } from "./diagnostics/logger";
import * as vscode from "vscode";
import { compilationDatabaseChangePresentation } from "./analysis/enginePresentation";
import { AnalysisService } from "./analysis/analysisService";
import { BuiltinService } from "./builtin/builtinService";
import { manageEditorProviders } from "./builtin/editorIntegration";
import { registerEditorProviders } from "./builtin/editorProviders";
import { showIndexActivity } from "./builtin/indexProgress";
import { configuredAnalysisEngine, showInvalidAnalysisEngine, type AnalysisEngine } from "./analysis/analysisEngine";
import {
  microsoftProviderStatus,
  MicrosoftProviderConfigurationError,
} from "./analysis/microsoftProviderStatus";
import {
  activeProviderConflicts,
  LLVM_CLANGD_EXTENSION_ID,
  MICROSOFT_CPP_EXTENSION_ID,
} from "./analysis/providerConflictModel";
import { ClangdManager } from "./clangd/clangdManager";
import { ClangdLogOutputChannel } from "./clangd/clangdLog";
import { BookmarkExplorer } from "./bookmarks/bookmarkExplorer";
import { CallHierarchyRepository } from "./callHierarchy/callHierarchyRepository";
import { MicrosoftCallSyntax } from "./callHierarchy/microsoftCallSyntax";
import { registerCommands } from "./commands/registerCommands";
import {
  isCppDocument,
  readConfiguration,
} from "./configuration/configuration";
import { workspaceSettingsFile } from "./configuration/guidedSetting";
import { ContextController } from "./context/contextController";
import { isOutputDocument } from "./utils/documentEvents";
import { ProjectDiagnostics } from "./diagnostics/projectDiagnostics";
import { ReliabilityStatusBar } from "./diagnostics/reliabilityStatusBar";
import { runtimeDiagnostics } from "./diagnostics/runtimeDiagnostics";
import { NavigationHistoryExplorer } from "./history/navigationHistoryExplorer";
import { SymbolSearchExplorer } from "./symbols/symbolSearchExplorer";
import { CombinedViewManager } from "./combined/combinedViewManager";
import type { CombinedRole, CombinedSlot } from "./combined/combinedModel";
import { ProjectFilesExplorer } from "./projectFiles/projectFilesExplorer";
import { TextSearchExplorer } from "./textSearch/textSearchExplorer";
import {
  WorkspaceSessionManager,
  WorkspaceSessionSnapshot,
} from "./session/workspaceSession";
import { sessionForAnalysisEngine } from "./session/workspaceSessionModel";
import { TypeHierarchyExplorer } from "./typeHierarchy/typeHierarchyExplorer";
import { TypeHierarchyRepository } from "./typeHierarchy/typeHierarchyRepository";
import { IncludeHierarchyExplorer } from "./includeHierarchy/includeHierarchyExplorer";
import { IncludeHierarchyRepository } from "./includeHierarchy/includeHierarchyRepository";
import { RelationshipGraphPanel } from "./relationshipGraph/relationshipGraphPanel";
import { ViewRegistry } from "./views/viewRegistry";
import { ViewDiscovery } from "./views/viewDiscovery";
import { EngineSelection } from "./activation/engineSelection";
import { COMMANDS, VIEWS, CONTEXT_KEYS, type ViewId } from "./ids";
import { initializeContextKeys, startAnalysisEngine } from "./activation/runtimeInitialization";
import { registerGettingStarted } from "./commands/extensionControlCommands";

let manager: ClangdManager | undefined;
let workspaceSession: WorkspaceSessionManager | undefined;
let builtinService: BuiltinService | undefined;

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const channel = vscode.window.createOutputChannel("C Insight");
  const readLogLevel = () => logLevel(vscode.workspace.getConfiguration("cInsight").get("logLevel"));
  const output = new InsightLogger(channel, readLogLevel(),
    () => vscode.workspace.workspaceFolders?.map(folder => folder.uri.fsPath) ?? []);
  installLogger(output);
  context.subscriptions.push(channel, vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration("cInsight.logLevel")) output.setLevel(readLogLevel());
  }));
  const clangdOutput = vscode.window.createOutputChannel("C Insight: clangd", {
    log: true,
  });
  context.subscriptions.push(output, clangdOutput);
  const selection = new EngineSelection(context, output);
  let engine: AnalysisEngine;
  try { engine = configuredAnalysisEngine(); }
  catch (error) {
    registerGettingStarted(context);
    output.error("Engine", "Invalid engine setting", error);
    showInvalidAnalysisEngine(error);
    return;
  }
  const logEnvironment = () => output.debug("Engine", () => {
    const setting = vscode.workspace.getConfiguration("cInsight").inspect("engine");
    const source = setting?.workspaceValue !== undefined ? "workspace" : setting?.globalValue !== undefined ? "user" : "default";
    const remote = vscode.env.remoteName;
    const host = !remote ? "local" : ["wsl", "ssh-remote", "dev-container"].includes(remote) ? remote : "remote";
    return `selected=${engine} source=${source} pending=${selection.pending} extension=${context.extension.packageJSON.version} vscode=${vscode.version} platform=${process.platform}-${process.arch} host=${host}`;
  });
  logEnvironment();
  if (!selection.pending) selection.remember();
  manager = new ClangdManager(
    output,
    new ClangdLogOutputChannel(clangdOutput),
    selection.pending,
  );
  const builtin = engine === "builtin" ? new BuiltinService(context, output) : undefined;
  builtinService = builtin;
  if (builtin) context.subscriptions.push(builtin);
  const analysis = new AnalysisService(manager, output, engine, builtin, context, selection);
  context.subscriptions.push(analysis);
  const viewDiscovery = new ViewDiscovery(context, output, () => analysis.needsSetup ||
    (engine === "microsoft" && !context.globalState.get("microsoftEngineSemanticProviderNoticeShown")));
  context.subscriptions.push(viewDiscovery);
  const syntax = engine === "microsoft" ? new MicrosoftCallSyntax(context.extensionPath) : undefined;
  if (syntax) context.subscriptions.push(syntax);
  const callRepository = new CallHierarchyRepository(analysis, syntax);
  const navigationHistory = new NavigationHistoryExplorer();
  const bookmarks = new BookmarkExplorer(context);
  const symbolSearch = new SymbolSearchExplorer(analysis);
  const symbolSearchRegistration = viewDiscovery.registerView(
    VIEWS.WORKSPACE_SYMBOLS,
    symbolSearch,
    { webviewOptions: { retainContextWhenHidden: true } },
  );
  const typeRepository = new TypeHierarchyRepository(analysis);
  const typeHierarchy = new TypeHierarchyExplorer(analysis, typeRepository);
  const includeRepository = new IncludeHierarchyRepository();
  const includeHierarchy = new IncludeHierarchyExplorer(includeRepository);
  const relationshipGraph = new RelationshipGraphPanel(
    analysis,
    callRepository,
    typeRepository,
    includeRepository,
    bookmarks,
    output,
  );
  const views = new ViewRegistry(
    analysis,
    navigationHistory,
    bookmarks,
    typeHierarchy,
    includeHierarchy,
    callRepository,
    context.extensionUri,
    context.globalState,
    viewDiscovery.registerView,
  );
  const controller = new ContextController(
    analysis,
    callRepository,
    views,
    output,
  );
  const projectFiles = new ProjectFilesExplorer(context.extensionUri, viewDiscovery.registerView);
  const textSearch = new TextSearchExplorer(context.extensionUri, viewDiscovery.registerView, context.extensionMode === vscode.ExtensionMode.Test);
  const combinedViews = new CombinedViewManager(context, {
    create: (role, view) => {
      if (role === "preview") views.preview.createPresentation(view);
      else if (role === "workspaceSymbols") symbolSearch.resolveWebviewView(view);
      else if (role === "textSearch") textSearch.resolveWebviewView(view);
      else if (role === "projectFiles") return projectFiles.view.createPresentation(view);
      else return views.createPresentation(`cInsight.${role}` as ViewId, view);
      return undefined;
    },
    prefer: (role, tree, view) => {
      if (role === "workspaceSymbols") symbolSearch.preferPresentation(view);
      if (role === "textSearch") textSearch.preferPresentation(view);
      if (!tree) return;
      if (role === "projectFiles") projectFiles.view.prefer(tree);
      else views.preferPresentation(`cInsight.${role}` as ViewId, tree);
    },
    flags: () => ({...views.presentationFlags(), [CONTEXT_KEYS.CONTEXT_PINNED]: controller.isPinned,
      [CONTEXT_KEYS.PROJECT_FILES_LOCKED]: projectFiles.isLocked}),
  }, viewDiscovery.registerView);
  context.subscriptions.push(combinedViews);
  context.subscriptions.push(views.callers.onDidChangeTreeData(() => combinedViews.refreshActions()));
  const databaseLog = new DatabaseLog(context.extensionPath, output);
  const projectDiagnostics = new ProjectDiagnostics(
    manager,
    analysis,
    context,
    engine,
    callRepository,
    databaseLog,
  );
  context.subscriptions.push(databaseLog, vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration("cInsight.logLevel")) {
      logEnvironment();
      databaseLog.observe(projectDiagnostics.selectedDatabase);
    }
  }));
  registerGettingStarted(context, {
    analysis, diagnostics: projectDiagnostics, output, manager,
    disableLlvm: () => disableConflictingProviders(context, [LLVM_CLANGD_EXTENSION_ID]),
  });
  if (analysis.onDidChangeMacroEncodingStatus) context.subscriptions.push(analysis.onDidChangeMacroEncodingStatus(() => {
    void projectDiagnostics.refresh();
  }));
  workspaceSession = new WorkspaceSessionManager(context, {
    capture: () => ({
      engine,
      history: vscode.workspace
        .getConfiguration("cInsight.session")
        .get<boolean>("persistNavigationHistory", true)
        ? navigationHistory.sessionState()
        : undefined,
      preview: views.preview.sessionState(),
      references: views.referenceSessionState(),
      symbolSearch: symbolSearch.sessionState(),
      callHierarchy: vscode.workspace
        .getConfiguration("cInsight.session")
        .get<boolean>("restoreCallHierarchy", true)
        ? views.callHierarchySessionState()
        : undefined,
      relationshipGraph: vscode.workspace
        .getConfiguration("cInsight.session")
        .get<boolean>("restoreRelationshipGraph", true)
        ? relationshipGraph.sessionState()
        : undefined,
    }),
    onSnapshotLimited: (dropped, byteLength) => {
      output.warn("Session",
        `Workspace session limited to ${byteLength} bytes; dropped: ${dropped.join(", ")}.`,
      );
    },
  }, () => !analysis.needsSetup);
  const restoreSnapshot = async (
    snapshot: WorkspaceSessionSnapshot | undefined = workspaceSession?.load(true),
    progress?: vscode.Progress<{ message?: string; increment?: number }>,
    token?: vscode.CancellationToken,
  ): Promise<boolean> => {
    if (!snapshot) {
      return false;
    }
    const trace = output.trace("Session", () => `restore engine=${engine} graph=${!!snapshot?.relationshipGraph} calls=${!!snapshot?.callHierarchy} preview=${!!snapshot?.preview}`);
    const start = trace ? performance.now() : 0;
    const compatible = sessionForAnalysisEngine(snapshot, engine);
    snapshot = compatible.snapshot;
    if (compatible.dropped.length > 0) {
      output.warn("Session",
        `Workspace session engine changed; dropped semantic state: ${compatible.dropped.join(", ")}.`,
      );
    }
    const runStep = async (
      label: string,
      action: () => void | Promise<void>,
    ): Promise<void> => {
      if (token?.isCancellationRequested) {
        return;
      }
      trace?.(label);
      progress?.report({ message: label, increment: 100 / 6 });
      try {
        await action();
      } catch (error) {
        output.error("Session", `Workspace session ${label} failed`, error);
      }
    };
    await runStep("restoring navigation history", () => {
      if (
        vscode.workspace
          .getConfiguration("cInsight.session")
          .get<boolean>("persistNavigationHistory", true)
      ) {
        navigationHistory.restoreSession(snapshot.history);
      }
    });
    await runStep("restoring reference and symbol searches", async () => {
      await views.restoreReferenceSession(snapshot.references);
      await symbolSearch.restoreSession(snapshot.symbolSearch);
    });
    await runStep("restoring relationship graph", async () => {
      if (
        !analysis.needsSetup && snapshot.relationshipGraph &&
        vscode.workspace
          .getConfiguration("cInsight.session")
          .get<boolean>("restoreRelationshipGraph", true)
      ) {
        await relationshipGraph.restoreSession(snapshot.relationshipGraph);
      } else trace?.("graph skip=setup-unavailable-or-not-requested");
    });
    await runStep("checking call hierarchy location", async () => {
      if (
        analysis.needsSetup || !snapshot.callHierarchy ||
        !vscode.workspace
          .getConfiguration("cInsight.session")
          .get<boolean>("restoreCallHierarchy", true)
      ) {
        trace?.("calls skip=setup-unavailable-or-not-requested");
        return;
      }
      const call = snapshot.callHierarchy;
      const uri = vscode.Uri.parse(call.uri);
      if (!(await workspaceUriExists(uri))) {
        output.warn("Session", () =>
          `Workspace call hierarchy restore skipped: location is unavailable (${output.file(uri.fsPath)}).`,
        );
        return;
      }
      await controller.resolveNow(
        uri,
        new vscode.Position(call.position.line, call.position.character),
        { manualCallHierarchy: true, manualReferences: true },
      );
      if (!token?.isCancellationRequested) {
        await views.restoreCallHierarchyDepths(call);
      }
    });
    await runStep("restoring code preview", async () => {
      if (!snapshot.preview) {
        return;
      }
      const uri = vscode.Uri.parse(snapshot.preview.uri);
      if (!(await workspaceUriExists(uri))) {
        output.warn("Session", () =>
          `Workspace Code Preview restore skipped: location is unavailable (${output.file(uri.fsPath)}).`,
        );
        return;
      }
      await views.preview.restoreSession(snapshot.preview);
    });
    await runStep("finalizing workspace session", () => undefined);
    if (token?.isCancellationRequested) {
      output.info("Session", "Workspace session restore cancelled; partial state retained.");
    }
    trace?.(() => `finished cancelled=${!!token?.isCancellationRequested} durationMs=${Math.round(performance.now() - start)}`);
    return true;
  };
  const restoreWithProgress = async (
    snapshot: WorkspaceSessionSnapshot | undefined = workspaceSession?.load(true),
  ): Promise<boolean> => {
    if (!snapshot) {
      return false;
    }
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t("C Insight: Restoring workspace session"),
        cancellable: true,
      },
      (progress, token) => restoreSnapshot(snapshot, progress, token),
    );
  };
  const initialSession = workspaceSession.load();
  output.debug("Session", () => `startup snapshot=${initialSession ? "available" : "missing-or-disabled"}`);
  const reliabilityStatusBar = new ReliabilityStatusBar(selection.pending);
  reliabilityStatusBar.update(
    projectDiagnostics.currentReliability,
    manager.currentIndexProgress,
    builtin?.status,
  );
  const compilationDatabaseWatcher = vscode.workspace.createFileSystemWatcher(
    "**/compile_commands.json",
  );
  let documentSymbolsTimer: NodeJS.Timeout | undefined;
  let documentSymbolViewportTimer: NodeJS.Timeout | undefined;
  let compilationDatabaseTimer: NodeJS.Timeout | undefined;
  let providerConflictTimer: NodeJS.Timeout | undefined;
  let projectDiagnosticsTimer: NodeJS.Timeout | undefined;
  let indexWasRunning = false;
  let documentSymbolsGeneration = 0;
  let documentSymbolsFollowEditorCenter =
    readConfiguration().documentSymbolsFollowEditorCenter;
  const providerConflictPromptState: ProviderConflictPromptState = {
    inFlight: false,
    warned: new Set<string>(),
  };
  const scheduleProviderConflictCheck = (
    editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor,
    delay = 250,
  ): void => {
    if (providerConflictTimer) {
      clearTimeout(providerConflictTimer);
      providerConflictTimer = undefined;
    }
    if (selection.pending || engine !== "clangd" || !editor || !isCppDocument(editor.document)) {
      return;
    }
    providerConflictTimer = setTimeout(() => {
      providerConflictTimer = undefined;
      void warnAboutConflicts(
        context,
        engine,
        editor.document.uri,
        providerConflictPromptState,
      );
    }, delay);
  };
  const scheduleDocumentSymbols = (
    editor: vscode.TextEditor | undefined,
    delay: number,
  ): void => {
    if (editor && isOutputDocument(editor.document)) return;
    documentSymbolsGeneration += 1;
    const generation = documentSymbolsGeneration;
    if (documentSymbolsTimer) {
      clearTimeout(documentSymbolsTimer);
    }
    if (!views.isViewVisible(VIEWS.SYMBOLS)) {
      output.compact("DocumentSymbols", "hidden", "skip=hidden");
      documentSymbolsTimer = undefined;
      return;
    }
    output.compact("DocumentSymbols", "schedule", () => `scheduled generation=${generation} delayMs=${delay}`);
    documentSymbolsTimer = setTimeout(() => {
      documentSymbolsTimer = undefined;
      void updateDocumentSymbols(
        editor,
        analysis,
        views,
        output,
        () => generation === documentSymbolsGeneration,
      );
    }, delay);
  };
  const scheduleDocumentSymbolViewport = (
    editor: vscode.TextEditor | undefined,
    delay = 75,
  ): void => {
    if (editor && isOutputDocument(editor.document)) return;
    if (documentSymbolViewportTimer) {
      clearTimeout(documentSymbolViewportTimer);
    }
    if (!views.isViewVisible(VIEWS.SYMBOLS)) {
      documentSymbolViewportTimer = undefined;
      return;
    }
    documentSymbolViewportTimer = setTimeout(() => {
      documentSymbolViewportTimer = undefined;
      views.updateDocumentSymbolViewport(
        editor?.document.uri,
        editor?.visibleRanges ?? [],
        documentSymbolsFollowEditorCenter,
      );
    }, delay);
  };
  const scheduleProjectDiagnosticsRefresh = (delay = 500): void => {
    if (projectDiagnosticsTimer) {
      clearTimeout(projectDiagnosticsTimer);
    }
    projectDiagnosticsTimer = setTimeout(() => {
      projectDiagnosticsTimer = undefined;
      void projectDiagnostics.refresh();
    }, delay);
  };
  const scheduleCompilationDatabaseRefresh = (
    uri: vscode.Uri,
    change: "created" | "changed" | "deleted",
  ): void => {
    if (engine === "builtin" || selection.pending) {
      output.debug("CompilationDB", () => `event=${change} path=${output.file(uri.fsPath)} skip=${selection.pending ? "awaiting-engine" : "builtin"}`);
      return;
    }
    databaseLog.event(uri.fsPath, change);
    if (compilationDatabaseTimer) {
      clearTimeout(compilationDatabaseTimer);
    }
    compilationDatabaseTimer = setTimeout(() => {
      compilationDatabaseTimer = undefined;
      const trace = databaseLog.takeBatch(uri.fsPath, change);
      void (async () => {
        const wasActive = projectDiagnostics.usesCompilationDatabase(uri);
        trace?.(() => `activeBefore=${wasActive} engine=${engine}`);
        projectDiagnostics.invalidateCompilationDatabase();
        includeHierarchy.invalidate();
        relationshipGraph.markStale("compilation database changed");
        await projectDiagnostics.refresh(undefined, trace);
        const isActive = projectDiagnostics.usesCompilationDatabase(uri);
        trace?.(() => `activeAfter=${isActive}`);
        if (!wasActive && !isActive) {
          trace?.("decision=skip reason=inactive-path");
          return;
        }
        views.markResultsStale(vscode.l10n.t("the compilation database changed"));
        const presentation = compilationDatabaseChangePresentation(
          vscode.l10n,
          engine,
          change,
        );
        trace?.(() => `decision=prompt-${presentation.primaryAction.action} reason=active-path-event`);
        const action = await vscode.window.showInformationMessage<vscode.MessageItem & { action: "restart" | "reload" | "later" }>(
          presentation.message,
          presentation.primaryAction,
          presentation.later,
        );
        trace?.(() => `choice=${action?.action ?? "dismissed"}`);
        if (action?.action === "restart") {
          trace?.("restart started");
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t("Reloading C Insight compilation database"),
            },
            () => manager!.restart("database"),
          );
          trace?.("restart completed");
          controller.refresh();
          await projectDiagnostics.refresh();
        } else if (action?.action === "reload") {
          await vscode.commands.executeCommand("workbench.action.reloadWindow");
        }
      })().catch((error: unknown) => {
        trace?.("refresh or action failed");
        output.error("CompilationDB", `Compilation database refresh failed`, error);
      });
    }, 750);
  };
  context.subscriptions.push(
    manager,
    views,
    navigationHistory,
    bookmarks,
    symbolSearch,
    symbolSearchRegistration,
    textSearch,
    projectFiles,
    typeHierarchy,
    includeHierarchy,
    relationshipGraph,
    workspaceSession,
    controller,
    projectDiagnostics,
    reliabilityStatusBar,
    compilationDatabaseWatcher,
    relationshipGraph.onDidClose(() => {
      void workspaceSession?.save();
    }),
  );

  registerCommands(
    context,
    {
      manager,
      analysis,
      controller,
      views,
      projectDiagnostics,
      navigationHistory,
      bookmarks,
      symbolSearch,
      typeHierarchy,
      includeHierarchy,
      workspaceSession,
      engine,
      restoreWorkspaceSession: () => restoreWithProgress(),
      projectFiles,
      combinedViews,
      textSearch,
      viewDiscovery,
    },
  );
  viewDiscovery.ready();
  if (context.extensionMode === vscode.ExtensionMode.Test) {
    context.subscriptions.push(vscode.commands.registerCommand("cInsight.test.builtinRuntime", () => ({
      analysis, builtin, manager, views, callRepository, reliabilityStatusBar, workspaceState: context.workspaceState,
    })));
    context.subscriptions.push(
      vscode.commands.registerCommand("cInsight.test.textSearchState", () => textSearch.stateForTest()),
      vscode.commands.registerCommand("cInsight.test.textSearchMessage", (message: unknown) => textSearch.receive(message)),
      vscode.commands.registerCommand("cInsight.test.textSearchResultMessage", (generation: number, message: unknown) => textSearch.resultMessageForTest(generation, message)),
      vscode.commands.registerCommand("cInsight.test.textSearchApply", (id: string) => textSearch.applyForTest(id)),
    );
    context.subscriptions.push(
      vscode.commands.registerCommand("cInsight.test.viewDiscoveryState", () => viewDiscovery.stateForTest()),
      vscode.commands.registerCommand("cInsight.test.combinedState", () => combinedViews.stateForTest()),
      vscode.commands.registerCommand("cInsight.test.combinedPanePicker", () => combinedViews.panePickerForTest()),
      vscode.commands.registerCommand("cInsight.test.combinedTree", (slot: CombinedSlot, role: CombinedRole, message?: unknown) => combinedViews.interactionForTest(slot, role, message)),
      vscode.commands.registerCommand("cInsight.test.combinedBrowser", (slot: CombinedSlot, action?: unknown) => combinedViews.browserForTest(slot, action)),
      vscode.commands.registerCommand("cInsight.test.resultTreeInteraction", (id, message) =>
        id === VIEWS.PROJECT_FILES ? projectFiles.view.interactionForTest(message) : views.resultTreeInteractionForTest(id, message),
      ),
      vscode.commands.registerCommand("cInsight.test.projectFilesState", () => projectFiles.stateForTest()),
      vscode.commands.registerCommand("cInsight.test.documentSymbolsLocked", () => views.isDocumentSymbolsLocked),
      vscode.commands.registerCommand("cInsight.test.documentSymbolsFollowState", () => views.documentSymbolFollowStateForTest()),
      vscode.commands.registerCommand("cInsight.test.documentSymbolViewport", (uri: string, line: number) =>
        views.updateDocumentSymbolViewport(vscode.Uri.parse(uri), [new vscode.Range(line, 0, line, 0)], true),
      ),
      vscode.commands.registerCommand("cInsight.test.projectFilesController", () => projectFiles),
      vscode.commands.registerCommand("cInsight.test.previewState", () =>
        views.preview.sessionState(),
      ),
      vscode.commands.registerCommand("cInsight.test.clearPreview", () =>
        views.preview.clear(),
      ),
      vscode.commands.registerCommand("cInsight.test.definitionAtCursor", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isCppDocument(editor.document)) return [];
        return analysis.definition(editor.document.uri, editor.selection.active);
      }),
      vscode.commands.registerCommand("cInsight.test.requestTiming", () =>
        analysis.requestTimingStats(),
      ),
      vscode.commands.registerCommand("cInsight.test.runtimeDiagnostics", () =>
        runtimeDiagnostics.snapshot(),
      ),
      vscode.commands.registerCommand("cInsight.test.callHierarchyState", () =>
        views.callHierarchyInteractionState(),
      ),
      vscode.commands.registerCommand("cInsight.test.symbolSearchState", () =>
        symbolSearch.interactionState(),
      ),
      vscode.commands.registerCommand(
        "cInsight.test.symbolSearchQuery",
        (query: string) => symbolSearch.searchForTest(query),
      ),
      vscode.commands.registerCommand(
        "cInsight.test.expandCallHierarchy",
        (direction: "incoming" | "outgoing", depth: number) =>
          views.expandCallHierarchyToDepth(direction, depth),
      ),
      vscode.commands.registerCommand(
        "cInsight.test.activateCallOccurrence",
        (
          direction: "incoming" | "outgoing",
          label: string,
          ordinal: number,
        ) => views.activateCallOccurrenceForTest(direction, label, ordinal),
      ),
      vscode.commands.registerCommand(
        "cInsight.test.activateCallerDeclaration",
        (label: string) => views.activateCallerDeclarationForTest(label),
      ),
      vscode.commands.registerCommand("cInsight.test.invalidateCallHierarchy", () =>
        views.invalidateCallHierarchy(),
      ),
      vscode.commands.registerCommand("cInsight.test.navigationState", () => ({
        visibility: views.navigationVisibility,
        preview: views.preview.sessionState(),
        scheduler: analysis.requestSchedulerStats(),
        timing: analysis.requestTimingStats(),
      })),
      vscode.commands.registerCommand(
        "cInsight.test.followPreviewDefinition",
        (line: number, character: number) =>
          views.preview.followDefinition(new vscode.Position(line, character)),
      ),
      vscode.commands.registerCommand("cInsight.test.referenceBasedCallers", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isCppDocument(editor.document)) return undefined;
        const definitions = await analysis.definition(
          editor.document.uri,
          editor.selection.active,
        );
        const definition = definitions[0];
        if (!definition) return { roots: 0, callers: 0 };
        const wordRange = editor.document.getWordRangeAtPosition(
          editor.selection.active,
        );
        const name = wordRange
          ? editor.document.getText(wordRange)
          : "function";
        const roots = [analysis.callNode({
          name,
          kind: vscode.SymbolKind.Function,
          uri: definition.uri.toString(),
          range: {
            start: {
              line: definition.range.start.line,
              character: definition.range.start.character,
            },
            end: {
              line: definition.range.end.line,
              character: definition.range.end.character,
            },
          },
          selectionRange: {
            start: {
              line: definition.range.start.line,
              character: definition.range.start.character,
            },
            end: {
              line: definition.range.end.line,
              character: definition.range.end.character,
            },
          },
        })];
        if (!roots[0]) {
          return {
            roots: 0,
            callers: 0,
            evidence: callRepository.microsoftCallerEvidenceStats(),
          };
        }
        const callers = await callRepository.incoming(roots[0]);
        return {
          roots: roots.length,
          callers: callers.length,
          evidence: callRepository.microsoftCallerEvidenceStats(),
        };
      }),
      vscode.commands.registerCommand("cInsight.test.referenceDiagnostics", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isCppDocument(editor.document)) return undefined;
        const definitions = await analysis.definition(
          editor.document.uri,
          editor.selection.active,
        );
        const fromCursor = await analysis.references(
          editor.document.uri,
          editor.selection.active,
          false,
        );
        const definition = definitions[0];
        const fromDefinition = definition
          ? await analysis.references(
              definition.uri,
              definition.range.start,
              false,
            )
          : [];
        const firstReference = fromDefinition[0] ?? fromCursor[0];
        const symbols = firstReference
          ? await analysis.documentSymbols(firstReference.uri)
          : [];
        return {
          definition: definition
            ? `${definition.uri}:${definition.range.start.line + 1}`
            : undefined,
          fromCursor: fromCursor.length,
          fromDefinition: fromDefinition.length,
          cursorSamples: fromCursor.slice(0, 5).map((location) =>
            `${location.uri}:${location.range.start.line + 1}`,
          ),
          definitionSamples: fromDefinition.slice(0, 5).map((location) =>
            `${location.uri}:${location.range.start.line + 1}`,
          ),
          symbols: symbols.slice(0, 12).map((symbol) =>
            "location" in symbol
              ? {
                  form: "SymbolInformation",
                  name: symbol.name,
                  kind: symbol.kind,
                  start: symbol.location.range.start.line + 1,
                  end: symbol.location.range.end.line + 1,
                }
              : {
                  form: "DocumentSymbol",
                  name: symbol.name,
                  kind: symbol.kind,
                  start: symbol.range.start.line + 1,
                  end: symbol.range.end.line + 1,
                },
          ),
        };
      }),
      vscode.commands.registerCommand("cInsight.test.microsoftCallees", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isCppDocument(editor.document)) return undefined;
        const roots = await callRepository.prepare(
          editor.document.uri,
          editor.selection.active,
        );
        if (!roots[0]) {
          return {
            roots: 0,
            callees: 0,
            evidence: callRepository.microsoftCalleeEvidenceStats(),
          };
        }
        const callees = await callRepository.outgoing(roots[0]);
        return {
          roots: roots.length,
          callees: callees.length,
          evidence: callRepository.microsoftCalleeEvidenceStats(),
        };
      }),
    );
  }
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "cInsight.relationshipGraph.show",
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (
          !editor ||
          editor.document.uri.scheme !== "file" ||
          !isCppDocument(editor.document)
        ) {
          void vscode.window.showWarningMessage(
            vscode.l10n.t("C Insight: Open and activate a local C/C++ source or header file first."),
          );
          return;
        }
        await relationshipGraph.showAt(
          editor.document.uri,
          editor.selection.active,
        );
      },
    ),
    vscode.commands.registerCommand(
      "cInsight.relationshipGraph.showFile",
      () => {
        const editor = vscode.window.activeTextEditor;
        if (
          !editor ||
          editor.document.uri.scheme !== "file" ||
          !isCppDocument(editor.document)
        ) {
          void vscode.window.showWarningMessage(
            vscode.l10n.t("C Insight: Open and activate a local C/C++ source or header file first."),
          );
          return;
        }
        relationshipGraph.showFile(editor.document.uri);
      },
    ),
    vscode.commands.registerCommand(
      "cInsight.relationshipGraph.exportText",
      () => relationshipGraph.exportGraph("text"),
    ),
    vscode.commands.registerCommand(
      "cInsight.relationshipGraph.exportJson",
      () => relationshipGraph.exportGraph("json"),
    ),
    vscode.commands.registerCommand(
      "cInsight.relationshipGraph.exportMermaid",
      () => relationshipGraph.exportGraph("mermaid"),
    ),
  );
  context.subscriptions.push(
    manager.onDidChangeState((state) => {
      void projectDiagnostics.refresh();
      if (state === "restarting" || state === "starting") {
        views.preview.invalidateCandidates();
        views.markResultsStale(vscode.l10n.t("clangd restarted"));
        views.invalidateCallHierarchy();
        typeHierarchy.invalidate();
        includeHierarchy.invalidate();
        relationshipGraph.markStale("clangd restarted");
      }
    }),
    manager.onDidChangeIndexProgress((progress) => {
      const indexCompleted =
        indexWasRunning && progress.status === "idle";
      if (progress.status === "indexing" && !indexWasRunning) {
        views.markResultsStale(vscode.l10n.t("background indexing restarted"));
      }
      indexWasRunning = progress.status === "indexing";
      if (indexCompleted) {
        views.preview.invalidateCandidates();
        void controller.refreshPreferredDefinitionLocations();
      }
      reliabilityStatusBar.update(
        projectDiagnostics.currentReliability,
        progress,
        builtin?.status,
      );
      void projectDiagnostics.refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && isOutputDocument(editor.document)) return;
      if (editor && isCppDocument(editor.document)) analysis.suggestSetup();
      scheduleDocumentSymbols(editor, 0);
      scheduleDocumentSymbolViewport(editor, 0);
      scheduleProviderConflictCheck(editor);
      void projectDiagnostics.refresh(editor);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      if (event.textEditor === vscode.window.activeTextEditor) {
        scheduleDocumentSymbolViewport(event.textEditor);
      }
    }),
    views.onDidChangeNavigationVisibility((id) => {
      if (
        id === VIEWS.SYMBOLS &&
        views.isViewVisible(VIEWS.SYMBOLS)
      ) {
        scheduleDocumentSymbols(vscode.window.activeTextEditor, 0);
        scheduleDocumentSymbolViewport(vscode.window.activeTextEditor, 0);
      }
    }),
    vscode.languages.onDidChangeDiagnostics(() =>
      scheduleProjectDiagnosticsRefresh()
    ),
    projectDiagnostics.onDidRefresh((roots) => views.status.setRoots(roots)),
    projectDiagnostics.onDidChangeReliability((reliability) => {
      views.updateReliability(reliability);
      reliabilityStatusBar.update(
        reliability,
        manager!.currentIndexProgress,
        builtin?.status,
      );
    }),
    compilationDatabaseWatcher.onDidChange((uri) =>
      scheduleCompilationDatabaseRefresh(uri, "changed"),
    ),
    compilationDatabaseWatcher.onDidCreate((uri) =>
      scheduleCompilationDatabaseRefresh(uri, "created"),
    ),
    compilationDatabaseWatcher.onDidDelete((uri) =>
      scheduleCompilationDatabaseRefresh(uri, "deleted"),
    ),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (output.isEnabled("debug") && isCppDocument(document)) output.debug("Editor", () => `saved=${output.file(document.uri.fsPath)}`);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (isOutputDocument(event.document)) return;
      if (event.contentChanges.length && output.isEnabled("debug") && isCppDocument(event.document)) {
        output.compact("Editor", "edit", () => `edited=${output.file(event.document.uri.fsPath)}`);
      }
      bookmarks.handleDocumentChange(event.document);
      includeHierarchy.handleDocumentChange(event.document);
      views.preview.handleDocumentChange(event);
      relationshipGraph.markStale("source changed");
      if (isCppDocument(event.document)) {
        typeHierarchy.sourceChanged();
      }
      const editor = vscode.window.activeTextEditor;
      if (editor?.document === event.document) {
        views.markPinnedViewsStale();
        views.markCallHierarchyDirty();
        scheduleDocumentSymbols(editor, 800);
      }
    }),
    new vscode.Disposable(() => {
      if (documentSymbolsTimer) {
        clearTimeout(documentSymbolsTimer);
      }
      if (documentSymbolViewportTimer) {
        clearTimeout(documentSymbolViewportTimer);
      }
      if (compilationDatabaseTimer) {
        clearTimeout(compilationDatabaseTimer);
      }
      if (providerConflictTimer) {
        clearTimeout(providerConflictTimer);
      }
      if (projectDiagnosticsTimer) {
        clearTimeout(projectDiagnosticsTimer);
      }
    }),
    vscode.extensions.onDidChange(() => {
      providerConflictPromptState.warned.clear();
      scheduleProviderConflictCheck(undefined, 0);
      if (engine === "microsoft") scheduleProjectDiagnosticsRefresh(0);
    }),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (event.affectsConfiguration("cInsight.clangd.macroEncodingFallback")) {
        views.markCallHierarchyDirty();
      }
      if (
        event.affectsConfiguration("C_Cpp.intelliSenseEngine") ||
        event.affectsConfiguration("clangd.enable")
      ) {
        providerConflictPromptState.warned.clear();
        scheduleProviderConflictCheck(undefined, 0);
        if (engine === "microsoft") scheduleProjectDiagnosticsRefresh(0);
      }
      if (event.affectsConfiguration("cInsight.codePreview")) {
        views.preview.configurationChanged(event);
      }
      if (
        event.affectsConfiguration(
          "cInsight.documentSymbols.followEditorCenter",
        )
      ) {
        documentSymbolsFollowEditorCenter =
          readConfiguration().documentSymbolsFollowEditorCenter;
        scheduleDocumentSymbolViewport(vscode.window.activeTextEditor, 0);
      }
      if (event.affectsConfiguration("cInsight.documentSymbols.sortBy")) views.documentSymbolSortChanged();
      if (
        event.affectsConfiguration(
          "cInsight.references.autoExpandGroups",
        )
      ) {
        await views.referenceExplorer.groupExpansionConfigurationChanged();
      }
      if (event.affectsConfiguration("cInsight.callHierarchy")) {
        views.invalidateCallHierarchy();
        relationshipGraph.markStale("call hierarchy configuration changed");
        controller.refresh();
      }
      if (event.affectsConfiguration("cInsight.microsoft.callersMode")) {
        views.invalidateCallHierarchy();
        relationshipGraph.markStale("Microsoft Callers mode changed");
        controller.refresh();
      }
      if (event.affectsConfiguration("cInsight.typeHierarchy")) {
        typeHierarchy.invalidate();
        relationshipGraph.markStale("type hierarchy configuration changed");
      }
      if (event.affectsConfiguration("cInsight.includeHierarchy")) {
        includeHierarchy.invalidate();
        relationshipGraph.markStale(
          "include hierarchy configuration changed",
        );
      }
      if (event.affectsConfiguration("cInsight.relationshipGraph")) {
        relationshipGraph.markStale("relationship graph configuration changed");
      }
      if (event.affectsConfiguration("cInsight.history")) {
        navigationHistory.configurationChanged();
      }
      if (event.affectsConfiguration("cInsight.bookmarks")) {
        bookmarks.configurationChanged();
      }
      if (event.affectsConfiguration("cInsight.symbolSearch")) {
        symbolSearch.configurationChanged();
      }
      if (event.affectsConfiguration("cInsight.session")) {
        workspaceSession?.startAutosave();
      }
      if (
        [
          "cInsight.engine",
          "cInsight.clangd.path",
          "cInsight.clangd.arguments",
          "cInsight.clangd.logLevel",
          "cInsight.compileCommandsDir",
          "cInsight.fallbackFlags",
          "cInsight.backgroundIndex",
        ].some((section) => event.affectsConfiguration(section))
      ) {
        if (event.affectsConfiguration("cInsight.engine")) {
          try { configuredAnalysisEngine(); }
          catch (error) { output.error("Engine", "Invalid engine setting", error); showInvalidAnalysisEngine(error, engine); return; }
        }
        views.markResultsStale(vscode.l10n.t("the analysis configuration changed"));
        projectDiagnostics.invalidateCompilationDatabase();
        includeHierarchy.invalidate();
        if (event.affectsConfiguration("cInsight.engine")) {
          output.debug("Engine", () => `setting changed running=${engine} selected=${configuredAnalysisEngine()} reload-required`);
          selection.changed();
        } else if (engine === "clangd" && !selection.pending) {
          await manager?.restart("configuration").catch((error: unknown) => {
            output.error("Engine", `Configuration restart failed`, error);
          });
          controller.refresh();
        }
      }
    }),
  );

  let lastProgressRefresh = 0;
  let resumeAfterBuild = false;
  let controllerStarted = false;
  const updateSetup = () => {
    views.updateSetup();
    symbolSearch.updateSetup();
    reliabilityStatusBar.update(projectDiagnostics.currentReliability, manager!.currentIndexProgress, builtin?.status);
  };
  const resumeBrowsing = () => {
    if (!controllerStarted) return;
    controller.refresh();
    symbolSearch.updateSetup(true);
  };
  if (builtin) context.subscriptions.push(
    builtin.consent.onDidChange(reason => {
      if (reason === "mute") return;
      resumeAfterBuild = reason === "allow";
      updateSetup();
      scheduleProjectDiagnosticsRefresh(0);
      if (reason === "existing") resumeBrowsing();
      if (reason === "reset") {
        const editor = vscode.window.activeTextEditor;
        if (editor && isCppDocument(editor.document)) analysis.suggestSetup();
      }
    }),
    builtin.onDidChangeProgress(status => {
      if (status.available && status.progress && !showIndexActivity(status.progress)) return;
      reliabilityStatusBar.update(projectDiagnostics.currentReliability, manager!.currentIndexProgress, status);
      if (views.isViewVisible(VIEWS.STATUS) && (!status.progress || performance.now() - lastProgressRefresh >= 1000)) {
        lastProgressRefresh = performance.now();
        void projectDiagnostics.refresh();
      }
    }),
    builtin.onDidCommit(() => {
      views.markCallHierarchyDirty();
      views.preview.invalidateCandidates();
    }),
    builtin.onDidChange(status => {
      if (resumeAfterBuild && status.available && !status.updating) {
        resumeAfterBuild = false;
        resumeBrowsing();
      }
      scheduleProjectDiagnosticsRefresh(150);
    }),
    builtin.onDidInvalidate(() => {
      views.markCallHierarchyDirty();
      views.markPinnedViewsStale();
      relationshipGraph.markStale("source index changed");
    }),
  );

  await initializeContextKeys(engine, selection.pending);
  const active = vscode.window.activeTextEditor;
  const hasSource = !!active && isCppDocument(active.document);
  if (builtin && (initialSession || hasSource)) await builtin.consent.check();
  updateSetup();
  if (hasSource) analysis.suggestSetup();
  if (selection.pending) {
    return;
  }
  await projectDiagnostics.refresh();

  registerProviderSettingRestore(context);
  if (builtin) context.subscriptions.push(manageEditorProviders(
    active => registerEditorProviders(analysis, active, output),
    conflicts => {
      scheduleProjectDiagnosticsRefresh(0);
      if (conflicts.length) void warnAboutConflicts(context, "builtin", undefined, providerConflictPromptState, conflicts);
    },
  ));
  const startBrowsing = async () => {
    await projectDiagnostics.refresh();
    if (initialSession) {
      await restoreWithProgress(initialSession).catch((error: unknown) => {
        output.error("Session", `Workspace session restore failed`, error);
      });
    }
    workspaceSession?.startAutosave();
    controllerStarted = true;
    controller.start();
    await updateDocumentSymbols(
      vscode.window.activeTextEditor,
      analysis,
      views,
      output,
    );
    scheduleProviderConflictCheck(undefined, 0);
  };
  try {
    await startAnalysisEngine(engine, manager, output, () => {
      void showMicrosoftEngineNotice(context);
    });
  } catch (error) {
    if (engine === "clangd") {
      // A corrected path or a manual retry can recover without reactivating the extension.
      const retry = manager.onDidStart(() => {
        retry.dispose();
        void startBrowsing().catch(error => output.error("Session", `Failed to resume browsing`, error));
      });
      context.subscriptions.push(retry);
    }
    if (engine === "microsoft") {
      manager.failExternalEngine();
    }
    output.error("Engine", `${engine} startup failed`, error);
    await projectDiagnostics.refresh();
    if (engine === "microsoft") {
      await handleMicrosoftStartupFailure(
        context,
        error,
        vscode.window.activeTextEditor?.document.uri,
      );
    } else {
      void showAnalysisEngineStartupFailure(engine, error);
    }
    return;
  }
  await startBrowsing();
}

async function handleMicrosoftStartupFailure(
  context: vscode.ExtensionContext,
  error: unknown,
  resource?: vscode.Uri,
): Promise<void> {
  if (
    error instanceof MicrosoftProviderConfigurationError &&
    error.state === "ambiguous"
  ) {
    const status = microsoftProviderStatus(resource);
    if (status.conflicts.includes(LLVM_CLANGD_EXTENSION_ID)) {
      const disableLlvm = vscode.l10n.t("Disable LLVM clangd for This Workspace");
      const change = vscode.l10n.t("Switch Analysis Engine…");
      const openWorkspaceSettings = vscode.l10n.t("Open Workspace Settings");
      const action = await vscode.window.showErrorMessage(
        vscode.l10n.t("C Insight could not start the Microsoft analysis engine because the LLVM clangd extension is also enabled. {target}", {
          target: workspaceSettingTargetDescription(),
        }),
        ...(vscode.workspace.workspaceFolders?.length
          ? [disableLlvm]
          : []),
        openWorkspaceSettings,
        change,
      );
      if (action === change) {
        await vscode.commands.executeCommand(COMMANDS.SELECT_ENGINE);
      } else if (action === disableLlvm) {
        try {
          await disableConflictingProviders(context, [
            LLVM_CLANGD_EXTENSION_ID,
          ]);
        } catch (writeError) {
          const followUp = await vscode.window.showErrorMessage(
            vscode.l10n.t("C Insight could not update clangd.enable in Workspace settings: {error}", { error: String(writeError) }),
            openWorkspaceSettings,
          );
          if (followUp === openWorkspaceSettings) {
            await vscode.commands.executeCommand(
              "workbench.action.openWorkspaceSettingsFile",
            );
          }
        }
      } else if (action === openWorkspaceSettings) {
        await vscode.commands.executeCommand(
          "workbench.action.openWorkspaceSettingsFile",
        );
      }
      return;
    }
  }
  await showAnalysisEngineStartupFailure("microsoft", error);
}

async function showAnalysisEngineStartupFailure(
  engine: "clangd" | "microsoft" | "builtin",
  error: unknown,
): Promise<void> {
  const openSettings = vscode.l10n.t("Open Settings");
  const change = vscode.l10n.t("Switch Analysis Engine…");
  const label = engine === "builtin" ? vscode.l10n.t("Built-in Index") : engine === "microsoft" ? "Microsoft C/C++" : "clangd";
  const detail = engine === "clangd" && manager ? manager.startupFailureMessage(error)
    : error instanceof Error ? error.message : String(error);
  const action = await vscode.window.showErrorMessage(
    vscode.l10n.t("C Insight could not start the {engine} analysis engine. {error}", { engine: label, error: detail }),
    openSettings,
    change,
  );
  if (action === change) {
    await vscode.commands.executeCommand(COMMANDS.SELECT_ENGINE);
  } else if (action === openSettings) {
    await vscode.commands.executeCommand(
      "workbench.action.openSettings",
      engine === "builtin" ? "cInsight.builtin" : engine === "clangd"
        ? "cInsight.clangd.path"
        : "C_Cpp.intelliSenseEngine",
    );
  }
}

export async function deactivate(): Promise<void> {
  await workspaceSession?.save();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([builtinService?.flush().catch(() => undefined), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
  finally { clearTimeout(timer); }
  await manager?.stop();
}

async function workspaceUriExists(uri: vscode.Uri): Promise<boolean> {
  if (uri.scheme === "untitled") {
    return false;
  }
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function updateDocumentSymbols(
  editor: vscode.TextEditor | undefined,
  analysis: AnalysisService,
  views: ViewRegistry,
  output: InsightLogger,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  if (analysis.awaitingEngine || !views.isViewVisible(VIEWS.SYMBOLS)) {
    return;
  }
  if (!editor || !isCppDocument(editor.document)) {
    if (isCurrent()) {
      views.clearSymbols();
    }
    return;
  }
  const trace = output.trace("DocumentSymbols", () => `query file=${output.file(editor.document.uri.fsPath)}`);
  const started = trace ? performance.now() : 0;
  try {
    const symbols = await analysis.documentSymbols(editor.document.uri);
    trace?.(() => `roots=${symbols.length} current=${isCurrent()} durationMs=${Math.round(performance.now() - started)}`);
    if (isCurrent()) {
      views.updateSymbols(editor.document.uri, symbols);
      views.updateDocumentSymbolViewport(
        editor.document.uri,
        editor.visibleRanges,
        readConfiguration().documentSymbolsFollowEditorCenter,
      );
    }
  } catch (error) {
    if (isCurrent()) {
      trace?.("failed");
      output.error("DocumentSymbols", `Document symbols failed`, error);
    }
  }
}

async function warnAboutConflicts(
  context: vscode.ExtensionContext,
  engine: "clangd" | "microsoft" | "builtin",
  resource?: vscode.Uri,
  promptState?: ProviderConflictPromptState,
  detected?: string[],
): Promise<void> {
  if (context.workspaceState.get<boolean>("ignoredProviderConflict")) {
    return;
  }
  const conflicts = detected ?? activeProviderConflicts({
    engine,
    llvmClangdActive: Boolean(
      vscode.extensions.getExtension(LLVM_CLANGD_EXTENSION_ID)?.isActive,
    ),
    llvmClangdEnabled: vscode.workspace
      .getConfiguration("clangd", resource)
      .get<boolean>("enable", true),
    microsoftCppActive: Boolean(
      vscode.extensions.getExtension(MICROSOFT_CPP_EXTENSION_ID),
    ),
    microsoftIntelliSenseEngine: vscode.workspace
      .getConfiguration("C_Cpp", resource)
      .get<string>("intelliSenseEngine", "default"),
  });
  logger.compact("Engine", "conflicts", () => `provider-check engine=${engine} conflicts=${conflicts.join(",") || "none"}`);
  if (conflicts.length === 0) {
    return;
  }
  const fingerprint = conflicts.join("|");
  if (promptState?.inFlight || promptState?.warned.has(fingerprint)) {
    return;
  }
  if (promptState) {
    promptState.inFlight = true;
    promptState.warned.add(fingerprint);
  }
  try {
    const disableWorkspace = vscode.l10n.t("Disable for This Workspace");
    const openSettings = vscode.l10n.t("Open Settings");
    const ignoreWorkspace = vscode.l10n.t("Ignore for Workspace");
    const action = await vscode.window.showWarningMessage(
      engine === "builtin" ? vscode.l10n.t("C Insight paused its editor features because {providers} is active. C Insight views still use the Built-in Index. {target}", {
        providers: conflicts.join(", "), target: workspaceSettingTargetDescription(),
      }) : vscode.l10n.t("C Insight detected enabled C/C++ providers ({providers}). This may cause duplicate navigation results and indexing. {target}", {
        providers: conflicts.join(", "),
        target: workspaceSettingTargetDescription(),
      }),
      ...(vscode.workspace.workspaceFolders?.length
        ? [disableWorkspace]
        : []),
      openSettings,
      ignoreWorkspace,
    );
    if (action === disableWorkspace) {
      try {
        await disableConflictingProviders(context, conflicts);
      } catch (error) {
        const followUp = await vscode.window.showErrorMessage(
          vscode.l10n.t("C Insight could not update the workspace Provider settings: {error}", { error: String(error) }),
          vscode.l10n.t("Open Workspace Settings"),
        );
        if (followUp === vscode.l10n.t("Open Workspace Settings")) {
          await vscode.commands.executeCommand(
            "workbench.action.openWorkspaceSettingsFile",
          );
        }
      }
    } else if (action === openSettings) {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        conflicts.includes(MICROSOFT_CPP_EXTENSION_ID)
          ? "C_Cpp.intelliSenseEngine"
          : "clangd.enable",
      );
    } else if (action === ignoreWorkspace) {
      await context.workspaceState.update("ignoredProviderConflict", true);
    }
  } finally {
    if (promptState) {
      promptState.inFlight = false;
    }
  }
}

interface ProviderConflictPromptState {
  inFlight: boolean;
  warned: Set<string>;
}

type ProviderSettingSection = "C_Cpp" | "clangd";
type ProviderSettingKey = "intelliSenseEngine" | "enable";
type ProviderSettingValue = string | boolean | undefined;
type StoredConfigurationTarget = "workspace" | "workspaceFolder";

interface ProviderSettingChange {
  section: ProviderSettingSection;
  key: ProviderSettingKey;
  target: StoredConfigurationTarget;
  resource?: string;
  previousValue: ProviderSettingValue;
  appliedValue: Exclude<ProviderSettingValue, undefined>;
}

const providerSettingChangesKey = "providerSettingChanges";

async function disableConflictingProviders(
  context: vscode.ExtensionContext,
  conflicts: string[],
): Promise<void> {
  const target: StoredConfigurationTarget = "workspace";
  const configurationTarget = vscode.ConfigurationTarget.Workspace;
  const existing = context.workspaceState.get<ProviderSettingChange[]>(
    providerSettingChangesKey,
    [],
  );
  const changes = [...existing];
  const written: string[] = [];
  const apply = async (
    section: ProviderSettingSection,
    key: ProviderSettingKey,
    value: Exclude<ProviderSettingValue, undefined>,
  ): Promise<void> => {
    const configuration = vscode.workspace.getConfiguration(section);
    const inspected = configuration.inspect<ProviderSettingValue>(key);
    const previousValue = targetValue(inspected, target);
    const shouldRecord = !changes.some((item) =>
      item.section === section && item.key === key &&
      item.target === target && item.resource === undefined);
    if (shouldRecord) {
      changes.push({
        section,
        key,
        target,
        previousValue,
        appliedValue: value,
      });
    }
    await configuration.update(key, value, configurationTarget);
    written.push(`"${section}.${key}": ${JSON.stringify(value)}`);
    if (shouldRecord) {
      await context.workspaceState.update(providerSettingChangesKey, changes);
    }
  };
  if (conflicts.includes(MICROSOFT_CPP_EXTENSION_ID)) {
    await apply("C_Cpp", "intelliSenseEngine", "disabled");
  }
  if (conflicts.includes(LLVM_CLANGD_EXTENSION_ID)) {
    await apply("clangd", "enable", false);
  }
  const file = workspaceSettingsFile();
  const action = await vscode.window.showInformationMessage(
    [file?.fsPath, ...written, vscode.l10n.t("Reload Window to disable competing language features in this workspace. Use C Insight: Restore Provider Settings to undo.")].filter(Boolean).join(" · "),
    vscode.l10n.t("Reload Window"),
  );
  if (action === vscode.l10n.t("Reload Window")) {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

function registerProviderSettingRestore(
  context: vscode.ExtensionContext,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "cInsight.restoreProviderSettings",
      () => restoreProviderSettings(context),
    ),
  );
}

async function restoreProviderSettings(
  context: vscode.ExtensionContext,
): Promise<void> {
  const changes = context.workspaceState.get<ProviderSettingChange[]>(
    providerSettingChangesKey,
    [],
  );
  let restored = 0;
  let skipped = 0;
  let failed = 0;
  const retained: ProviderSettingChange[] = [];
  for (const change of changes) {
    const resource = change.resource
      ? vscode.Uri.parse(change.resource)
      : undefined;
    const configuration = vscode.workspace.getConfiguration(
      change.section,
      resource,
    );
    const current = targetValue(
      configuration.inspect<ProviderSettingValue>(change.key),
      change.target,
    );
    if (current !== change.appliedValue) {
      skipped += 1;
      continue;
    }
    try {
      await configuration.update(
        change.key,
        change.previousValue,
        change.target === "workspaceFolder"
          ? vscode.ConfigurationTarget.WorkspaceFolder
          : vscode.ConfigurationTarget.Workspace,
      );
      restored += 1;
    } catch {
      failed += 1;
      retained.push(change);
    }
  }
  await context.workspaceState.update(
    providerSettingChangesKey,
    retained.length ? retained : undefined,
  );
  void vscode.window.showInformationMessage(
    vscode.l10n.t("C Insight restored {restored} provider setting(s); skipped {skipped}; failed {failed}. Reload Window to apply the change.", { restored, skipped, failed }),
  );
}

function workspaceSettingTargetDescription(): string {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const file = workspaceSettingsFile();
  if (file) {
    return vscode.l10n.t("The quick fix will update Workspace settings ({path}).", { path: file.fsPath });
  }
  if (folders.length > 1) {
    return vscode.l10n.t("The quick fix will update the shared multi-root Workspace settings because clangd.enable does not support Workspace Folder scope.");
  }
  return vscode.l10n.t("Open Settings to configure the language services manually.");
}

function targetValue(
  inspected: ReturnType<vscode.WorkspaceConfiguration["inspect"]>,
  target: StoredConfigurationTarget,
): ProviderSettingValue {
  if (!inspected) return undefined;
  return target === "workspaceFolder"
    ? inspected.workspaceFolderValue as ProviderSettingValue
    : inspected.workspaceValue as ProviderSettingValue;
}

async function showMicrosoftEngineNotice(
  context: vscode.ExtensionContext,
): Promise<void> {
  const key = "microsoftEngineSemanticProviderNoticeShown";
  if (context.globalState.get<boolean>(key)) return;
  await context.globalState.update(key, true);
  void vscode.window.showInformationMessage(
    vscode.l10n.t("C Insight is using Microsoft C/C++ language service (cpptools) as its semantic analysis provider. Performance and query results may differ from clangd."),
  );
}
