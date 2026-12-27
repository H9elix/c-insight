import * as vscode from "vscode";
import { AnalysisService } from "../analysis/analysisService";
import { AnalysisEngine } from "../analysis/analysisEngine";
import { BookmarkExplorer } from "../bookmarks/bookmarkExplorer";
import { ClangdManager } from "../clangd/clangdManager";
import { ContextController } from "../context/contextController";
import { ProjectDiagnostics } from "../diagnostics/projectDiagnostics";
import { NavigationHistoryExplorer } from "../history/navigationHistoryExplorer";
import { IncludeHierarchyExplorer } from "../includeHierarchy/includeHierarchyExplorer";
import { COMMANDS, VIEWS, type CommandId } from "../ids";
import { WorkspaceSessionManager } from "../session/workspaceSession";
import { SymbolSearchExplorer } from "../symbols/symbolSearchExplorer";
import { TypeHierarchyExplorer } from "../typeHierarchy/typeHierarchyExplorer";
import { ViewRegistry } from "../views/viewRegistry";
import { ProjectFilesExplorer } from "../projectFiles/projectFilesExplorer";
import { TextSearchExplorer } from "../textSearch/textSearchExplorer";
import { registerCallHierarchyCommands } from "./callHierarchyCommands";
import { registerDiagnosticCommands } from "./diagnosticCommands";
import { registerExtensionControlCommands } from "./extensionControlCommands";
import { registerHierarchyCommands } from "./hierarchyCommands";
import { registerNavigationCommands } from "./navigationCommands";
import { registerReferenceCommands } from "./referenceCommands";
import { registerWorkspaceToolCommands } from "./workspaceToolCommands";
import { CombinedViewManager, registerCombinedCommands } from "../combined/combinedViewManager";
import type { ViewDiscovery } from "../views/viewDiscovery";
import { registerViewCommands } from "./viewCommands";
import { registerBuiltinIndexCommands } from "./builtinIndexCommands";

export interface CommandDependencies {
  manager: ClangdManager; analysis: AnalysisService; controller: ContextController;
  views: ViewRegistry; projectDiagnostics: ProjectDiagnostics;
  navigationHistory: NavigationHistoryExplorer; bookmarks: BookmarkExplorer;
  symbolSearch: SymbolSearchExplorer; typeHierarchy: TypeHierarchyExplorer;
  includeHierarchy: IncludeHierarchyExplorer; workspaceSession: WorkspaceSessionManager;
  engine: AnalysisEngine; restoreWorkspaceSession: () => Promise<boolean>;
  projectFiles: ProjectFilesExplorer;
  textSearch: TextSearchExplorer;
  combinedViews: CombinedViewManager;
  viewDiscovery: ViewDiscovery;
  refreshSymbols(): void;
}

const queries = new Set<CommandId>([COMMANDS.CONTEXT_REFRESH, COMMANDS.PREVIEW_REFRESH, COMMANDS.CALLERS_REFRESH,
  COMMANDS.CALLEES_REFRESH, COMMANDS.REFERENCES_REFRESH, COMMANDS.SYMBOLS_REFRESH, COMMANDS.GO_TO_DEFINITION, COMMANDS.FIND_REFERENCES,
  COMMANDS.SHOW_INCOMING_CALLS, COMMANDS.SHOW_OUTGOING_CALLS, COMMANDS.SEARCH_SYMBOLS,
  COMMANDS.SYMBOL_SEARCH_REFRESH, COMMANDS.RELATIONSHIP_GRAPH_SHOW, COMMANDS.REFRESH]);
const requireEngine = new Set<CommandId>([COMMANDS.RESTART_CLANGD, COMMANDS.SESSION_RESTORE,
  COMMANDS.DIAGNOSTICS_COPY_REPORT, COMMANDS.DIAGNOSTICS_EXPORT_TEXT, COMMANDS.DIAGNOSTICS_EXPORT_JSON]);

export function registerCommands(context: vscode.ExtensionContext, dependencies: CommandDependencies): void {
  const register = (id: CommandId, callback: (...args: unknown[]) => unknown): void => {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      const analysis = dependencies.analysis;
      if (analysis.needsSetup && (queries.has(id) || (analysis.awaitingEngine && requireEngine.has(id)))) {
        await analysis.checkExistingIndex();
        if (analysis.needsSetup) { analysis.suggestSetup(); return; }
      }
      try { return await callback(...args); }
      finally { dependencies.combinedViews.refreshActions(); }
    }));
  };
  const activePosition = (): { uri: vscode.Uri; position: vscode.Position } | undefined => {
    const editor = vscode.window.activeTextEditor;
    return editor ? { uri: editor.document.uri, position: editor.selection.active } : undefined;
  };
  const d = dependencies;
  register(COMMANDS.CALLERS_EXPAND_ALL, () => d.views.setBranches(VIEWS.CALLERS, true));
  register(COMMANDS.CALLEES_EXPAND_ALL, () => d.views.setBranches(VIEWS.CALLEES, true));
  register(COMMANDS.SUPERTYPES_EXPAND_ALL, () => d.views.setBranches(VIEWS.SUPERTYPES, true));
  register(COMMANDS.SUBTYPES_EXPAND_ALL, () => d.views.setBranches(VIEWS.SUBTYPES, true));
  register(COMMANDS.INCLUDES_EXPAND_ALL, () => d.views.setBranches(VIEWS.INCLUDES, true));
  register(COMMANDS.INCLUDED_BY_EXPAND_ALL, () => d.views.setBranches(VIEWS.INCLUDED_BY, true));
  register(COMMANDS.BOOKMARKS_EXPAND_ALL, () => d.views.setBranches(VIEWS.BOOKMARKS, true));
  register(COMMANDS.CALLERS_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.CALLERS, false));
  register(COMMANDS.CALLEES_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.CALLEES, false));
  register(COMMANDS.INCLUDES_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.INCLUDES, false));
  register(COMMANDS.INCLUDED_BY_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.INCLUDED_BY, false));
  register(COMMANDS.SUPERTYPES_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.SUPERTYPES, false));
  register(COMMANDS.SUBTYPES_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.SUBTYPES, false));
  register(COMMANDS.BOOKMARKS_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.BOOKMARKS, false));
  register(COMMANDS.REFERENCES_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.REFERENCES, false));
  register(COMMANDS.REFERENCES_EXPAND_ALL, () => d.views.setBranches(VIEWS.REFERENCES, true));
  register(COMMANDS.SYMBOLS_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.SYMBOLS, false));
  register(COMMANDS.SYMBOLS_EXPAND_ALL, () => d.views.setBranches(VIEWS.SYMBOLS, true));
  register(COMMANDS.STATUS_COLLAPSE_ALL, () => d.views.setBranches(VIEWS.STATUS, false));
  register(COMMANDS.STATUS_EXPAND_ALL, () => d.views.setBranches(VIEWS.STATUS, true));
  register(COMMANDS.SYMBOLS_REFRESH, () => d.refreshSymbols());
  register(COMMANDS.CONTEXT_REFRESH, () => d.controller.refreshView("context"));
  register(COMMANDS.PREVIEW_REFRESH, () => d.controller.refreshView("preview"));
  register(COMMANDS.REFERENCES_REFRESH, () => d.controller.refreshView("references"));
  register(COMMANDS.CALLERS_REFRESH, () => d.controller.refreshView("callers"));
  register(COMMANDS.CALLEES_REFRESH, () => d.controller.refreshView("callees"));
  register(COMMANDS.HISTORY_BACK, () => d.views.preview.moveHistory(-1));
  register(COMMANDS.HISTORY_FORWARD, () => d.views.preview.moveHistory(1));
  registerViewCommands(register, d.viewDiscovery);
  registerCombinedCommands(register, d.combinedViews);
  registerExtensionControlCommands(register, context, d.engine, d.manager, d.controller, d.views, () => {
    d.analysis.invalidateMacroEncoding();
    return d.analysis.refreshSourceIndex();
  }, d.analysis.awaitingEngine);
  registerBuiltinIndexCommands(register, d.analysis);
  registerNavigationCommands(
    register,
    d.analysis,
    d.navigationHistory,
    d.views.preview,
    d.controller,
    activePosition,
  );
  registerReferenceCommands(register, d.analysis, d.views, activePosition);
  registerCallHierarchyCommands(register, d.controller, d.views, activePosition);
  registerDiagnosticCommands(register, d.manager, d.projectDiagnostics, target => d.views.focusDiagnostics(target), d.engine);
  registerWorkspaceToolCommands(register, {
    history: d.navigationHistory, bookmarks: d.bookmarks, symbolSearch: d.symbolSearch,
    workspaceSession: d.workspaceSession,
    restoreWorkspaceSession: d.restoreWorkspaceSession,
    projectFiles: d.projectFiles,
    textSearch: d.textSearch,
    documentSymbols: {
      chooseSort: () => d.views.chooseDocumentSymbolSort(),
      setLocked: locked => d.views.setDocumentSymbolsLocked(locked),
    },
  });
  registerHierarchyCommands(register, d.typeHierarchy, d.includeHierarchy, activePosition);
}
