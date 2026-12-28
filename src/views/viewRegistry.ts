import { logger } from "../diagnostics/logger";
import * as vscode from "vscode";
import {
  CallHierarchyOutgoingCall,
  DocumentSymbol,
  SymbolInformation,
} from "vscode-languageclient/node";
import {
  AnalysisService,
  UnsupportedClangdFeatureError,
} from "../analysis/analysisService";
import { AnalysisReliability } from "../diagnostics/analysisReliability";
import { BookmarkExplorer } from "../bookmarks/bookmarkExplorer";
import {
  CallHierarchyRepository,
  CallSymbolLocations,
  IncomingCallResult,
} from "../callHierarchy/callHierarchyRepository";
import {
  memberCallerScopeKey,
  type MemberCallerOccurrenceScope,
} from "../callHierarchy/memberCallerScopeModel";
import { macroCallerAnchor, macroCallerScopeKey } from "../callHierarchy/macroCallerScopeModel";
import {
  CallOccurrence,
  projectCallOccurrences,
} from "../callHierarchy/callOccurrenceModel";
import { microsoftEmptyCallersMessage } from "../callHierarchy/microsoftCallerFallbackModel";
import { NavigationHistoryExplorer } from "../history/navigationHistoryExplorer";
import type {
  CallHierarchySessionState,
  ReferenceSessionState,
} from "../session/workspaceSession";
import { TypeHierarchyExplorer } from "../typeHierarchy/typeHierarchyExplorer";
import type { NavigationVisibility } from "../context/navigationDemand";
import { IncludeHierarchyExplorer } from "../includeHierarchy/includeHierarchyExplorer";
import {
  CallNode,
  LocationResult,
  LspSymbol,
  SymbolContext,
  ViewUpdateIntent,
} from "../models/types";
import {
  findExplicitIndirectCalls,
  looksLikeExplicitIndirectCall,
  recursionKind,
} from "../utils/callHierarchy";
import { findCallPaths } from "../utils/callPath";
import {
  defaultCallExpansionDirections,
  hierarchyExpansionMessage,
  hierarchyExpansionStopReason,
} from "../utils/hierarchyExpansion";
import { HierarchyTreeState } from "../utils/hierarchyTreeState";
import {
  HierarchyExportNode,
  hierarchyNodeStates,
  renderHierarchyExport,
} from "../utils/hierarchyExport";
import { shouldUpdatePinnedView } from "../utils/viewPin";
import { CodePreviewProvider, PreviewMode } from "./codePreviewProvider";
import { PreviewCandidates, type PreviewOrigin } from "./previewCandidates";
import { previewOrigin } from "./previewCandidatePicker";
import { ReferenceExplorer } from "./referenceExplorer";
import { SourceLineCache } from "./sourceLineCache";
import { MutableTreeProvider, TreeNode, viewStatusNode } from "./treeNode";
import { writeExportWithinBudget } from "../utils/exportWriter";
import { COMMANDS, CONTEXT_KEYS, INTERNAL_COMMANDS, VIEWS, type ViewId } from "../ids";
import { ViewLifecycle } from "./viewLifecycle";
import type { ViewRegistrar } from "./viewDiscovery";
import { WebviewResultTree } from "./resultTreeView";
import { ResultTreeFollowController } from "./resultTreeFollowController";
import { CallHierarchyViewState } from "./callHierarchyViewState";
import { symbolKindIconId } from "../symbols/symbolPresentation";
import { documentSymbolSort, sortDocumentSymbolSiblings } from "../symbols/documentSymbolSortModel";
import {
  DocumentSymbolFocusCandidate,
  documentSymbolAtLine,
  visibleCenterLine,
} from "../symbols/documentSymbolFocusModel";
import {
  functionLocationSignature,
  independentDeclarationLocations,
  preferredFunctionLocation,
  PreferredFunctionLocation,
} from "../utils/definitionLocation";

export class ViewRegistry implements vscode.Disposable {
  readonly context = new MutableTreeProvider();
  readonly references: MutableTreeProvider;
  readonly referenceExplorer: ReferenceExplorer;
  readonly callers = new MutableTreeProvider();
  readonly callees = new MutableTreeProvider();
  readonly symbols = new MutableTreeProvider();
  readonly status = new MutableTreeProvider();
  readonly preview: CodePreviewProvider;
  private readonly lifecycle: ViewLifecycle;
  get onDidChangeNavigationVisibility(): vscode.Event<string> {
    return this.lifecycle.onDidChangeVisibility;
  }
  private readonly sourceLines = new SourceLineCache();
  private readonly callTreeState = {
    incoming: new HierarchyTreeState(),
    outgoing: new HierarchyTreeState(),
  };
  private readonly callChildContributions = new WeakMap<TreeNode, { count: number; keys: string[] }>();
  private callRootSignature = "";
  private callRootDisplaySignature = "";
  private callExpansion?: vscode.CancellationTokenSource;
  private readonly pendingCalleeValues = new WeakMap<TreeNode, () => void>();
  private readonly automaticCallees = new WeakSet<TreeNode>();
  private readonly callViewState = new CallHierarchyViewState();
  private expandedMacroTargetAvailable = false;

  presentationFlags(): Readonly<Record<string, boolean>> {
    return {
      [CONTEXT_KEYS.CLANGD_ENGINE]: !this.analysis.awaitingEngine && this.analysis.analysisEngine === "clangd",
      [CONTEXT_KEYS.BUILTIN_ENGINE]: this.analysis.analysisEngine === "builtin",
      [CONTEXT_KEYS.DOCUMENT_SYMBOLS_LOCKED]: this.isDocumentSymbolsLocked,
      [CONTEXT_KEYS.REFERENCES_PINNED]: this.referenceExplorer.isPinned,
      [CONTEXT_KEYS.CALL_HIERARCHY_PINNED]: this.callViewState.pinned,
      [CONTEXT_KEYS.CALLERS_EXPANDED_MACRO_TARGET_AVAILABLE]: this.expandedMacroTargetAvailable,
    };
  }
  private currentSymbolName?: string;
  private currentPreviewOrigin?: PreviewOrigin;
  private currentPreferredLocation?: PreferredFunctionLocation<LocationResult>;
  private reliability: AnalysisReliability = {
    level: "reliable",
    issues: [],
  };
  private readonly callResultsStaleReason: Partial<Record<"incoming" | "outgoing", string>> = {};
  private callHierarchyDirty = false;
  private readonly expandedCallPaths = {
    incoming: new Set<string>(),
    outgoing: new Set<string>(),
  };
  private documentSymbolUri?: string;
  private documentSymbolCandidates: Array<
    DocumentSymbolFocusCandidate<TreeNode>
  > = [];
  private documentSymbolPresentation = new Map<
    TreeNode,
    { description?: string; iconId: string; kind: number; order: number }
  >();
  private focusedDocumentSymbol?: TreeNode;
  private documentSymbolFollow?: ResultTreeFollowController;
  private readonly documentSymbolFollows = new Map<WebviewResultTree, ResultTreeFollowController>();

  createPresentation(id: ViewId, view: vscode.WebviewView): WebviewResultTree | undefined {
    const tree = this.lifecycle.get(id);
    if (tree instanceof WebviewResultTree) return tree.createPresentation(view);
    return undefined;
  }

  preferPresentation(id: ViewId, presentation: WebviewResultTree): void {
    const tree = this.lifecycle.get(id);
    if (tree instanceof WebviewResultTree) tree.prefer(presentation);
  }

  get isDocumentSymbolsLocked(): boolean { return this.documentSymbolFollow?.isLocked ?? false; }

  documentSymbolFollowStateForTest() { return this.documentSymbolFollow?.stateForTest(); }

  get navigationVisible(): boolean {
    return Object.values(this.navigationVisibility).some(Boolean);
  }

  get navigationVisibility(): NavigationVisibility {
    return {
      context: this.isViewVisible(VIEWS.CONTEXT),
      preview: this.preview.visible,
      references: this.isViewVisible(VIEWS.REFERENCES),
      callers: this.isViewVisible(VIEWS.CALLERS),
      callees: this.isViewVisible(VIEWS.CALLEES),
    };
  }

  isViewVisible(id: ViewId): boolean {
    return this.lifecycle.isVisible(id);
  }

  async toggleCallLayout(id: typeof VIEWS.CALLERS | typeof VIEWS.CALLEES): Promise<void> {
    const tree = this.lifecycle.get(id);
    if (tree instanceof WebviewResultTree) {
      const horizontal = tree.toggleCallLayout();
      await this.layoutStorage.update(id + ".horizontal", horizontal);
    }
  }

  async focusView(id: ViewId): Promise<void> {
    const tree = this.lifecycle.get(id);
    if (tree?.focus) await tree.focus();
    else await vscode.commands.executeCommand(`${id}.focus`);
  }

  async focusDiagnostics(target?: string): Promise<void> {
    await this.focusView(VIEWS.STATUS);
    if (!target) return;
    const pending = [...this.status.getRoots()];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.id === target) {
        await this.lifecycle.get(VIEWS.STATUS)?.reveal(node, { focus: true, select: true, expand: true });
        return;
      }
      if (node.children) pending.push(...node.children);
    }
  }

  async setBranches(id: ViewId, expand: boolean): Promise<void> {
    const tree = this.lifecycle.get(id);
    if (tree instanceof WebviewResultTree) await (tree.visible ? tree : tree.activePresentation).setBranches(expand);
  }

  async resultTreeInteractionForTest(id: ViewId, message?: unknown): Promise<unknown> {
    const view = this.lifecycle.get(id);
    return view instanceof WebviewResultTree ? view.interactionForTest(message) : undefined;
  }

  beginContextPreview(generation: number, reclaim = true): void {
    this.preview.beginContextUpdate(generation, reclaim);
  }

  constructor(
    private readonly analysis: AnalysisService,
    history: NavigationHistoryExplorer,
    bookmarks: BookmarkExplorer,
    typeHierarchy: TypeHierarchyExplorer,
    includeHierarchy: IncludeHierarchyExplorer,
    private readonly callRepository: CallHierarchyRepository,
    extensionUri: vscode.Uri,
    private readonly layoutStorage: vscode.Memento,
    registerView?: ViewRegistrar,
  ) {
    this.lifecycle = new ViewLifecycle(extensionUri, registerView);
    this.preview = new CodePreviewProvider(analysis, history, undefined, vscode.Uri.joinPath(extensionUri, "dist", "codicons"));
    this.referenceExplorer = new ReferenceExplorer(
      analysis,
      this.sourceLines,
    );
    this.references = this.referenceExplorer.provider;
    this.context.setRoots([
      viewStatusNode(vscode.l10n.t("Place the cursor on a C/C++ symbol"), "idle"),
    ]);
    this.callers.setRoots([
      viewStatusNode(vscode.l10n.t("Place the cursor on a callable symbol"), "idle", {
        description: vscode.l10n.t("open Callers or run Show Incoming Calls to query"),
      }),
    ]);
    this.callees.setRoots([
      viewStatusNode(vscode.l10n.t("Place the cursor on a callable symbol"), "idle", {
        description: vscode.l10n.t("open Callees or run Show Outgoing Calls to query"),
      }),
    ]);
    const providers: Array<[ViewId, MutableTreeProvider]> = [
      [VIEWS.CONTEXT, this.context],
      [VIEWS.REFERENCES, this.references],
      [VIEWS.CALLERS, this.callers],
      [VIEWS.CALLEES, this.callees],
      [VIEWS.HISTORY, history.provider],
      [VIEWS.BOOKMARKS, bookmarks.provider],
      [VIEWS.SUPERTYPES, typeHierarchy.supertypes],
      [VIEWS.SUBTYPES, typeHierarchy.subtypes],
      [VIEWS.INCLUDES, includeHierarchy.includes],
      [VIEWS.INCLUDED_BY, includeHierarchy.includedBy],
      [VIEWS.SYMBOLS, this.symbols],
      [VIEWS.STATUS, this.status],
    ];
    for (const [id, provider] of providers) {
      provider.setInteractionScope(id);
      const tracksNavigation = new Set<ViewId>([
        VIEWS.CONTEXT, VIEWS.REFERENCES, VIEWS.CALLERS, VIEWS.CALLEES, VIEWS.SYMBOLS,
      ]).has(id);
      const treeView = this.lifecycle.createTreeView(id, provider, tracksNavigation,
        id === VIEWS.SYMBOLS ? {
          persistentFilter: true, filterLoadedChildren: true, selectFirstMatchOnFilter: true, trackInteraction: true,
          onActivate: (node, intent, revision, contextAction, presentation) => this.activateDocumentSymbol(node, intent, revision, contextAction, presentation),
          filterTitle: vscode.l10n.t("Filter symbols by name"),
          clearTitle: vscode.l10n.t("Clear symbol filter"),
          noMatchesTitle: vscode.l10n.t("No matching symbols"),
        } : id === VIEWS.CALLERS || id === VIEWS.CALLEES
          ? { filterLoadedChildren: true, callLayout: { horizontal: layoutStorage.get<boolean>(id + ".horizontal", false) } }
          : id === VIEWS.REFERENCES ? { sharedFilter: this.referenceExplorer, filterTitle: vscode.l10n.t("Match source text, file name, or path") }
          : id === VIEWS.BOOKMARKS ? { sharedFilter: bookmarks, filterTitle: vscode.l10n.t("Match bookmark name, group, file path, or symbol") }
          : { filterLoadedChildren: true });
      if (id === VIEWS.HISTORY && treeView instanceof WebviewResultTree) {
        history.setVisible(treeView.effectiveVisible);
        this.lifecycle.track(treeView.onDidChangeEffectiveVisibility(({visible}) => history.setVisible(visible)));
      }
      if (id === VIEWS.SYMBOLS && treeView instanceof WebviewResultTree) {
        this.documentSymbolFollow = new ResultTreeFollowController(treeView, {
          target: opened => this.documentSymbolFollowTarget(opened),
          key: node => node.id!,
          enabled: () => vscode.workspace.getConfiguration("cInsight.documentSymbols").get<boolean>("followEditorCenter", true),
        }, vscode.window);
        this.lifecycle.track(this.documentSymbolFollow);
        this.documentSymbolFollows.set(treeView, this.documentSymbolFollow);
        this.lifecycle.track(treeView.onDidCreatePresentation(presentation => {
          const follow = new ResultTreeFollowController(presentation, {
            target: opened => this.documentSymbolFollowTarget(opened), key: node => node.id!,
            enabled: () => vscode.workspace.getConfiguration("cInsight.documentSymbols").get<boolean>("followEditorCenter", true),
          }, vscode.window);
          follow.setLocked(this.isDocumentSymbolsLocked);
          this.documentSymbolFollows.set(presentation, follow);
          presentation.onDidDispose(() => { follow.dispose(); this.documentSymbolFollows.delete(presentation); });
        }));
      }
      const callDirection =
        id === VIEWS.CALLERS
          ? "incoming"
          : id === VIEWS.CALLEES
            ? "outgoing"
            : undefined;
      if (callDirection) {
        this.lifecycle.track(
          treeView.onDidExpandElement(({ element, loadedOnly }) => {
            if (element.callPath) {
              this.expandedCallPaths[callDirection].add(element.callPath);
              if (!loadedOnly && callDirection === "outgoing" && !this.automaticCallees.has(element)) {
                this.pendingCalleeValues.get(element)?.();
              }
            }
          }),
          treeView.onDidCollapseElement(({ element }) => {
            this.automaticCallees.delete(element);
            if (!element.callPath) {
              return;
            }
            const prefix = `${element.callPath}\u0000`;
            for (const path of this.expandedCallPaths[callDirection]) {
              if (path === element.callPath || path.startsWith(prefix)) {
                this.expandedCallPaths[callDirection].delete(path);
              }
            }
          }),
        );
      }
      if (id === VIEWS.SUPERTYPES) {
        typeHierarchy.attachTreeView("supertypes", treeView);
      }
      if (id === VIEWS.SUBTYPES) {
        typeHierarchy.attachTreeView("subtypes", treeView);
      }
      if (id === VIEWS.INCLUDES) {
        includeHierarchy.attachTreeView("includes", treeView);
      }
      if (id === VIEWS.INCLUDED_BY) {
        includeHierarchy.attachTreeView("includedBy", treeView);
      }
      if (
        id !== VIEWS.HISTORY &&
        id !== VIEWS.BOOKMARKS &&
        id !== VIEWS.WORKSPACE_SYMBOLS &&
        id !== VIEWS.SUPERTYPES &&
        id !== VIEWS.SUBTYPES &&
        id !== VIEWS.INCLUDES &&
        id !== VIEWS.INCLUDED_BY
      ) {
        this.lifecycle.track(provider);
      }
    }
    this.lifecycle.registerWebview(this.preview, this.preview.onDidChangeVisibility);
    this.lifecycle.track(this.sourceLines, this.referenceExplorer);
  }

  private readonly displayed = new Map<keyof NavigationVisibility, PreviewOrigin>();

  beginViewRefresh(role: keyof NavigationVisibility): () => boolean {
    if (role === "preview") return this.preview.beginManualRefresh();
    const target = this.displayed.get(role);
    return () => this.displayed.get(role) === target;
  }

  // A single-direction refresh can split the roots, even with a shared pin.
  private get differentCallTargets(): boolean {
    return this.displayed.get("callers") !== this.displayed.get("callees");
  }

  private publishContext(context: SymbolContext, candidates: PreviewCandidates, previewTitle: string): void {
    this.displayed.set("context", candidates.origin);
    const primary = context.callRoots[0];
    const hover = context.hover?.replace(/```[\w+-]*|```/g, "").trim();
    const roots: TreeNode[] = [
      {
        label: context.name ?? primary?.raw.name ?? "Symbol",
        description: primary?.raw.detail,
        tooltip: hover,
        icon: new vscode.ThemeIcon(
          primary ? "symbol-function" : "symbol-variable",
        ),
      },
    ];
    if (context.qualifiedName && context.qualifiedName !== context.name) {
      roots.push({
        label: context.qualifiedName,
        description: vscode.l10n.t("Qualified name"),
        tooltip: context.symbolId,
        icon: new vscode.ThemeIcon("symbol-namespace"),
      });
    }
    if (hover) {
      const signature = hover.split(/\r?\n/).find((line) => line.trim());
      if (signature) {
        roots.push({
          label: signature.trim(),
          description: vscode.l10n.t("Type / signature"),
          tooltip: hover,
          icon: new vscode.ThemeIcon("symbol-key"),
        });
      }
    }
    context.definitions.forEach((location, index) => {
      roots.push({
        ...this.locationNode(
          location,
          index === 0 ? "Definition" : `Definition ${index + 1}`,
          "definition",
        ),
        previewTitle,
        previewCandidates: candidates,
        description: `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`,
      });
    });
    context.declarations
      .filter(
        (declaration) =>
          !context.definitions.some(
            (definition) =>
              definition.uri.toString() === declaration.uri.toString() &&
              definition.range.isEqual(declaration.range),
          ),
      )
      .forEach((location, index) => {
        roots.push({
          ...this.locationNode(
            location,
            index === 0 ? "Declaration" : `Declaration ${index + 1}`,
            "declaration",
          ),
          previewTitle,
          previewCandidates: candidates,
          description: `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`,
        });
      });
    roots.push(
      {
        label: !context.referencesRequested
          ? vscode.l10n.t("References not queried")
          : context.detailsPending
            ? vscode.l10n.t("References loading…")
            : vscode.l10n.t("{count} references", { count: context.references.length }),
        description: !context.referencesRequested
          ? vscode.l10n.t("open References to query")
          : undefined,
        icon: new vscode.ThemeIcon("references"),
      },
      {
        label:
          !context.incomingRequested
            ? vscode.l10n.t("Callers not queried")
            : context.detailsPending
            ? vscode.l10n.t("Callers loading…")
            : context.incomingCount === undefined
            ? vscode.l10n.t("Callers unavailable")
            : vscode.l10n.t("{count} callers", { count: context.incomingCount }),
        description: !context.incomingRequested
          ? vscode.l10n.t("open Callers to query")
          : undefined,
        icon: new vscode.ThemeIcon("call-incoming"),
      },
      {
        label:
          !context.outgoingRequested
            ? vscode.l10n.t("Callees not queried")
            : context.detailsPending
            ? vscode.l10n.t("Callees loading…")
            : context.outgoingCount === undefined
            ? vscode.l10n.t("Callees unavailable")
            : vscode.l10n.t("{count} callees", { count: context.outgoingCount }),
        description: !context.outgoingRequested
          ? vscode.l10n.t("open Callees to query")
          : undefined,
        icon: new vscode.ThemeIcon("call-outgoing"),
      },
      {
        label: vscode.workspace.asRelativePath(context.uri),
        description: vscode.l10n.t("Line {line}", { line: context.position.line + 1 }),
        icon: new vscode.ThemeIcon("file-code"),
      },
    );
    this.context.setRoots(roots);

  }

  async publishRefresh(role: keyof NavigationVisibility, context: SymbolContext): Promise<void> {
    const primary = context.callRoots[0];
    const origin = previewOrigin(context.uri, context.position, context.name ?? primary?.raw.name);
    const title = context.qualifiedName ?? context.name ?? primary?.raw.name ?? (origin.name || "Symbol");
    const candidates = new PreviewCandidates(origin, context.definitions, context.declarations);
    const preferred = this.preferredLocation(context.definitions, context.declarations, primary);
    if (role === "context") {
      this.publishContext(context, candidates, title);
    } else if (role === "preview") {
      if (preferred) await this.preview.showLocation(preferred.location,
        preferred.kind === "definition" ? "definition" : "declaration", title, "selection", candidates);
    } else if (role === "references") {
      this.updateReferences(context.references, context.definitions, context.declarations,
        !!primary, title, true, origin);
    } else {
      const direction = role === "callers" ? "incoming" : "outgoing";
      this.displayed.set(role, origin);
      this.publishCallDirection(context, direction, preferred);
      const depth = vscode.workspace.getConfiguration("cInsight.callHierarchy").get<number>("defaultDepth", 1);
      if (depth > 0 && context.callRoots.length) await this.expandCallHierarchy(direction, depth, false);
    }
  }

  updateContext(
    context: SymbolContext,
    intent: ViewUpdateIntent = {},
  ): void {
    const primary = context.callRoots[0];
    this.currentSymbolName =
      context.qualifiedName ?? context.name ?? primary?.raw.name;
    const preferredLocation = this.preferredLocation(
      context.definitions,
      context.declarations,
      primary,
    );
    logger.debug("Navigation", () => `generation=${context.generation} definitions=${context.definitions.length} declarations=${context.declarations.length} preferred=${preferredLocation?.kind ?? "none"} referencesPinned=${this.referenceExplorer.isPinned} callsPinned=${this.callViewState.pinned}`);
    this.currentPreferredLocation = preferredLocation;
    const origin = previewOrigin(context.uri, context.position, context.name ?? primary?.raw.name);
    this.currentPreviewOrigin = origin;
    const candidates = new PreviewCandidates(origin, context.definitions, context.declarations);
    const previewTitle = this.currentSymbolName ?? (origin.name || "Symbol");
    this.publishContext(context, candidates, previewTitle);

    if (preferredLocation && this.preview.visible) {
      void this.preview.showContextLocation(
        preferredLocation.location,
        preferredLocation.kind === "definition" ? "definition" : "declaration",
        previewTitle,
        context.generation,
        candidates,
      );
    } else if (this.preview.visible) {
      this.preview.clearContext(context.generation);
    }
    if (
      (this.isViewVisible(VIEWS.REFERENCES) ||
        intent.manualReferences) &&
      (context.referencesRequested || intent.manualReferences) &&
      shouldUpdatePinnedView(
        this.referenceExplorer.isPinned,
        intent.manualReferences,
      )
    ) {
      this.displayed.set("references", origin);
      if (context.detailsPending) {
        this.referenceExplorer.loading();
      } else {
        this.updateReferences(
          context.references,
          context.definitions,
          context.declarations,
          context.callRoots.length > 0,
          this.currentSymbolName,
          intent.manualReferences,
        );
      }
    }
    const allowCallUpdate = shouldUpdatePinnedView(
      this.callViewState.pinned,
      intent.manualCallHierarchy,
    ) && (
      this.isViewVisible(VIEWS.CALLERS) ||
      this.isViewVisible(VIEWS.CALLEES) ||
      Boolean(intent.manualCallHierarchy)
    );
    logger.debug("CallHierarchy", () => `allowUpdate=${allowCallUpdate} roots=${context.callRoots.length} manual=${!!intent.manualCallHierarchy}`);
    const callRootSignature = context.callRoots.map((root) =>
      root.macroCallerScope
        ? `${root.key}:macro:${macroCallerScopeKey(root.macroCallerScope)}`
        : root.memberCallerScope
        ? `${root.key}:${memberCallerScopeKey(root.memberCallerScope)}`
        : root.key
    ).join("|");
    const callRootDisplaySignature = functionLocationSignature(preferredLocation);
    if (
      allowCallUpdate &&
      (this.callHierarchyDirty || this.differentCallTargets ||
        callRootSignature !== this.callRootSignature ||
        intent.manualCallHierarchy)
    ) {
      this.callHierarchyDirty = false;
      this.callRootSignature = callRootSignature;
      this.callRootDisplaySignature = callRootDisplaySignature;
      if (this.callViewState.pinned && intent.manualCallHierarchy) {
        this.callViewState.replacePinnedSymbol(this.currentSymbolName);
      }
      this.displayed.set("callers", origin);
      this.displayed.set("callees", origin);
      this.publishCallDirection(context, "incoming", preferredLocation);
      this.publishCallDirection(context, "outgoing", preferredLocation);
      void this.expandDefaultDepth(intent.manualCallDirection);
    } else if (
      allowCallUpdate &&
      callRootSignature === this.callRootSignature &&
      callRootDisplaySignature !== this.callRootDisplaySignature
    ) {
      this.callRootDisplaySignature = callRootDisplaySignature;
      this.updateCallerRootSymbolLocations(
        context.definitions,
        context.declarations,
      );
      this.updateCallRootPresentation(preferredLocation);
    } else if (allowCallUpdate && callRootSignature === this.callRootSignature) {
      this.updateCallerRootSymbolLocations(
        context.definitions,
        context.declarations,
      );
    }
  }

  private publishCallDirection(context: SymbolContext, direction: "incoming" | "outgoing",
    preferred?: PreferredFunctionLocation<LocationResult>): void {
    this.callTreeState[direction].reset();
    this.expandedCallPaths[direction].clear();
    this.callResultsStaleReason[direction] = undefined;
    if (direction === "incoming") {
      const roots = context.callRoots.map((root, index) => this.callTreeNode(root, direction, [], 0,
        index === 0 ? preferred : undefined,
        index === 0 ? {definitions: context.definitions, declarations: context.declarations} : undefined));
      this.callers.setRoots(this.withCallBanner(roots, direction));
      this.setExpandedMacroTargetAvailable(context.callRoots.some(root => root.macroCallerScope));
    } else {
      const roots = context.callRoots.filter(root => !root.syntheticMacroRoot && !root.localOwner)
        .map((root, index) => this.callTreeNode(root, direction, [], 0,
          index === 0 && !root.macroCallerScope ? preferred : undefined));
      this.callees.setRoots(this.withCallBanner(roots, direction));
    }
  }

  async updatePreferredDefinitionLocations(
    definitions: LocationResult[],
    declarations: LocationResult[],
    contextGeneration: number,
  ): Promise<boolean> {
    const callerRoot = this.callDataRoots(this.callers)
      .find((node) => node.callNode && node.callDepth === 0);
    const root = callerRoot?.callNode ??
      this.callDataRoots(this.callees)
        .find((node) => node.callNode && node.callDepth === 0)
        ?.callNode;
    const preferred = this.preferredLocation(definitions, declarations, root);
    this.currentPreferredLocation = preferred;
    if (!preferred) {
      return false;
    }
    if (
      !this.callViewState.pinned && !this.differentCallTargets &&
      callerRoot &&
      !callerRoot.callNode?.expandedMacroTarget
    ) {
      callerRoot.callSymbolLocations = { definitions, declarations };
      this.refreshCallerDeclarationChildren(callerRoot);
      this.callers.refresh(callerRoot);
    }
    if (this.preview.visible) {
      await this.preview.showContextLocation(
        preferred.location,
        preferred.kind === "definition" ? "definition" : "declaration",
        this.currentSymbolName ?? (this.currentPreviewOrigin?.name || "Symbol"),
        contextGeneration,
        this.currentPreviewOrigin && new PreviewCandidates(this.currentPreviewOrigin, definitions, declarations),
      );
    }
    const signature = functionLocationSignature(preferred);
    if (
      !this.callViewState.pinned && !this.differentCallTargets &&
      signature !== this.callRootDisplaySignature &&
      (this.isViewVisible(VIEWS.CALLERS) || this.isViewVisible(VIEWS.CALLEES))
    ) {
      this.callRootDisplaySignature = signature;
      this.updateCallRootPresentation(preferred);
    }
    return preferred.kind === "definition";
  }

  get preferredDefinitionNeedsUpgrade(): boolean {
    return this.currentPreferredLocation?.kind === "declaration-fallback" &&
      ((this.preview.visible && this.preview.acceptsContextUpdates) ||
        (!this.callViewState.pinned &&
          (this.isViewVisible(VIEWS.CALLERS) ||
            this.isViewVisible(VIEWS.CALLEES))));
  }

  updateReferences(
    locations: LocationResult[],
    definitions: LocationResult[] = [],
    declarations: LocationResult[] = [],
    callableSymbol = false,
    symbolName?: string,
    manual = false,
    target?: {uri: vscode.Uri; position: vscode.Position},
  ): void {
    if (!shouldUpdatePinnedView(this.referenceExplorer.isPinned, manual)) {
      return;
    }
    if (target) this.displayed.set("references", previewOrigin(target.uri, target.position, symbolName));
    this.referenceExplorer.update(
      locations,
      definitions,
      declarations,
      callableSymbol,
      symbolName,
    );
  }

  referencesFailed(error: unknown, manual = false): void {
    if (!shouldUpdatePinnedView(this.referenceExplorer.isPinned, manual)) {
      return;
    }
    this.referenceExplorer.failed(error);
  }

  updateSymbols(uri: vscode.Uri, symbols: LspSymbol[]): void {
    this.clearDocumentSymbolFocus(false);
    this.documentSymbolUri = uri.toString();
    this.documentSymbolCandidates = [];
    this.documentSymbolPresentation = new Map();
    const order = { value: 0 };
    const roots = symbols.map(symbol => this.symbolNode(uri, symbol, 0, order));
    this.symbols.setRoots(this.sortedDocumentSymbols(roots));
    this.scheduleDocumentSymbolFollow();
  }

  documentSymbolSortChanged(): void {
    this.symbols.setRoots(this.sortedDocumentSymbols(this.symbols.getRoots()));
  }

  async chooseDocumentSymbolSort(): Promise<void> {
    const configuration = vscode.workspace.getConfiguration("cInsight.documentSymbols");
    const current = documentSymbolSort(configuration.get("sortBy"));
    const choices = [
      { label: vscode.l10n.t("Source position"), value: "position" },
      { label: vscode.l10n.t("Symbol name"), value: "name" },
      { label: vscode.l10n.t("Symbol type"), value: "type" },
    ].map(choice => ({ ...choice, description: choice.value === current ? vscode.l10n.t("Current") : undefined }));
    const presentation = this.lifecycle.get(VIEWS.SYMBOLS);
    const follow = presentation instanceof WebviewResultTree
      ? this.documentSymbolFollows.get(presentation.activePresentation) : this.documentSymbolFollow;
    await follow?.interact(async () => {
      const selected = await vscode.window.showQuickPick(choices, { title: vscode.l10n.t("Sort Document Symbols") });
      if (selected) await configuration.update("sortBy", selected.value,
        vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
      const tree = this.lifecycle.get(VIEWS.SYMBOLS);
      if (tree instanceof WebviewResultTree) await tree.focus();
    });
  }

  async setDocumentSymbolsLocked(locked: boolean): Promise<void> {
    this.documentSymbolFollows.forEach(follow => follow.setLocked(locked));
    await vscode.commands.executeCommand("setContext", CONTEXT_KEYS.DOCUMENT_SYMBOLS_LOCKED, locked);
  }

  private sortedDocumentSymbols(roots: readonly TreeNode[]): TreeNode[] {
    const mode = documentSymbolSort(vscode.workspace.getConfiguration("cInsight.documentSymbols").get("sortBy"));
    const visit = (nodes: readonly TreeNode[]): TreeNode[] => {
      for (const node of nodes) if (node.children) node.children = visit(node.children);
      return sortDocumentSymbolSiblings(nodes, mode, node => {
        const metadata = this.documentSymbolPresentation.get(node);
        return { name: node.label, kind: metadata?.kind ?? 0, order: metadata?.order ?? 0,
          line: node.location?.range.start.line ?? 0, character: node.location?.range.start.character ?? 0 };
      });
    };
    return visit(roots);
  }

  clearSymbols(): void {
    this.clearDocumentSymbolFocus(false);
    this.documentSymbolUri = undefined;
    this.documentSymbolCandidates = [];
    this.documentSymbolPresentation.clear();
    this.symbols.clear();
  }

  updateDocumentSymbolViewport(
    uri: vscode.Uri | undefined,
    visibleRanges: readonly vscode.Range[],
    enabled: boolean,
  ): void {
    const centerLine = visibleCenterLine(
      visibleRanges.map((range) => ({
        startLine: range.start.line,
        endLine: range.end.line,
      })),
    );
    const next = enabled && uri?.toString() === this.documentSymbolUri &&
        centerLine !== undefined
      ? documentSymbolAtLine(this.documentSymbolCandidates, centerLine)
      : undefined;
    if (next === this.focusedDocumentSymbol) {
      return;
    }

    this.clearDocumentSymbolFocus(true);
    if (!next) {
      this.scheduleDocumentSymbolFollow();
      return;
    }
    const presentation = this.documentSymbolPresentation.get(next);
    if (!presentation) {
      return;
    }
    this.focusedDocumentSymbol = next;
    next.labelHighlights = [[0, next.label.length]];
    next.description = presentation.description
      ? `${presentation.description} · ${vscode.l10n.t("Editor center")}`
      : vscode.l10n.t("Editor center");
    next.icon = new vscode.ThemeIcon(
      presentation.iconId,
      new vscode.ThemeColor("list.highlightForeground"),
    );
    this.symbols.refresh(next);

    this.revealFocusedDocumentSymbol();
  }

  private revealFocusedDocumentSymbol(): void {
    this.scheduleDocumentSymbolFollow();
  }

  private scheduleDocumentSymbolFollow(): void { this.documentSymbolFollows.forEach(follow => follow.schedule()); }

  private documentSymbolFollowTarget(opened?: TreeNode): TreeNode | undefined {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.toString() !== this.documentSymbolUri) return undefined;
    if (opened?.location && editor?.selection.active.isEqual(opened.location.range.start)) {
      // A refresh may replace objects; IDs survive sorting and unchanged-document reloads.
      return this.documentSymbolPresentation.has(opened) ? opened
        : [...this.documentSymbolPresentation.keys()].find(node => node.id === opened.id);
    }
    return this.focusedDocumentSymbol;
  }

  private async activateDocumentSymbol(node: TreeNode, intent: "preview" | "open", inputRevision = 0, contextAction = false, presentation?: WebviewResultTree): Promise<void> {
    if (!node.location || !this.documentSymbolPresentation.has(node)) return;
    const follow = presentation ? this.documentSymbolFollows.get(presentation) : this.documentSymbolFollow;
    await follow?.activate(node, intent, inputRevision, async current => {
      if (!current()) return false;
      // Keep explicit Open Location's existing history and cursor-follow behavior.
      if (contextAction) await vscode.commands.executeCommand(COMMANDS.OPEN_LOCATION, node);
      else await vscode.commands.executeCommand(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION, node, VIEWS.SYMBOLS, intent);
      return true;
    });
  }

  updateReliability(reliability: AnalysisReliability): void {
    this.reliability = reliability;
    this.referenceExplorer.setReliability(reliability);
  }

  referenceSessionState(): ReferenceSessionState {
    return this.referenceExplorer.sessionState();
  }

  async restoreReferenceSession(
    state: ReferenceSessionState | undefined,
  ): Promise<void> {
    await this.referenceExplorer.restoreSession(state);
  }

  callHierarchySessionState(): CallHierarchySessionState | undefined {
    const roots = [
      ...this.callers.getRoots(),
      ...this.callees.getRoots(),
    ];
    const root = roots.find(
      (node) => node.callNode && node.callDepth === 0 && node.location,
    );
    if (!root?.location) {
      return undefined;
    }
    const memberScope = root.callNode?.memberCallerScope;
    const macroScope = root.callNode?.macroCallerScope;
    return {
      uri:
        macroScope?.queryUri ??
        memberScope?.queryUri ??
        root.location.uri.toString(),
      position: macroScope?.queryPosition ?? memberScope?.queryPosition ?? {
        line: root.location.range.start.line,
        character: root.location.range.start.character,
      },
      incomingDepth: maximumLoadedDepth(this.callers.getRoots()),
      outgoingDepth: maximumLoadedDepth(this.callees.getRoots()),
      incomingExpandedPaths: [...this.expandedCallPaths.incoming].slice(0, 500),
      outgoingExpandedPaths: [...this.expandedCallPaths.outgoing].slice(0, 500),
    };
  }

  callHierarchyInteractionState(): {
    pinned: boolean;
    pinnedSymbol?: string;
    pinnedStale: boolean;
    incomingRoots: string[];
    outgoingRoots: string[];
    incomingRootLocations: CallLocationSnapshot[];
    outgoingRootLocations: CallLocationSnapshot[];
    incomingLabels: string[];
    outgoingLabels: string[];
    incomingOccurrences: CallOccurrenceSnapshot[];
    outgoingOccurrences: CallOccurrenceSnapshot[];
    incomingDeclarations: CallLocationSnapshot[];
    incomingScopeHeadings: string[];
    incomingNavigationLabels: string[];
    loadedIncoming: number;
    loadedOutgoing: number;
    incomingCache: { hits: number; misses: number };
    outgoingCache: { hits: number; misses: number };
    callerEvidence: ReturnType<CallHierarchyRepository["microsoftCallerEvidenceStats"]>;
    calleeEvidence: ReturnType<CallHierarchyRepository["microsoftCalleeEvidenceStats"]>;
    session?: CallHierarchySessionState;
  } {
    return {
      pinned: this.callViewState.pinned,
      pinnedSymbol: this.callViewState.pinnedSymbol,
      pinnedStale: this.callViewState.pinnedStale,
      incomingRoots: this.callers.getRoots()
        .filter((node) => node.callNode && node.callDepth === 0)
        .map((node) => node.label),
      outgoingRoots: this.callees.getRoots()
        .filter((node) => node.callNode && node.callDepth === 0)
        .map((node) => node.label),
      incomingRootLocations: callRootSnapshots(this.callers.getRoots()),
      outgoingRootLocations: callRootSnapshots(this.callees.getRoots()),
      incomingLabels: this.callers.getRoots().map((node) => node.label),
      outgoingLabels: this.callees.getRoots().map((node) => node.label),
      incomingOccurrences: callOccurrenceSnapshots(this.callers.getRoots()),
      outgoingOccurrences: callOccurrenceSnapshots(this.callees.getRoots()),
      incomingDeclarations: callerDeclarationSnapshots(this.callers.getRoots()),
      incomingScopeHeadings: memberCallerScopeHeadings(this.callers.getRoots()),
      incomingNavigationLabels: flattenLoadedCallNavigationNodes(
        this.callers.getRoots(),
      ).map((node) => node.label),
      loadedIncoming: flattenLoadedCallNodes(this.callers.getRoots()).length,
      loadedOutgoing: flattenLoadedCallNodes(this.callees.getRoots()).length,
      incomingCache: this.callRepository.stats("incoming"),
      outgoingCache: this.callRepository.stats("outgoing"),
      callerEvidence: this.callRepository.microsoftCallerEvidenceStats(),
      calleeEvidence: this.callRepository.microsoftCalleeEvidenceStats(),
      session: this.callHierarchySessionState(),
    };
  }

  async activateCallOccurrenceForTest(
    direction: "incoming" | "outgoing",
    label: string,
    ordinal: number,
  ): Promise<boolean> {
    const provider = direction === "incoming" ? this.callers : this.callees;
    const occurrence = flattenLoadedCallNodes(provider.getRoots())
      .filter((node) => (node.callDepth ?? 0) > 0 && node.label === label)
      .sort(compareTreeNodeLocations)[ordinal - 1];
    if (!occurrence?.location) {
      return false;
    }
    await vscode.commands.executeCommand(
      "cInsight.activateTreeLocation",
      occurrence,
      direction === "incoming" ? VIEWS.CALLERS : VIEWS.CALLEES,
    );
    return true;
  }

  async activateCallerDeclarationForTest(label: string): Promise<boolean> {
    const declaration = flattenLoadedCallNavigationNodes(this.callers.getRoots())
      .find(
        (node) =>
          node.callSupplement === "call-declaration" &&
          node.label.startsWith(`${label} ·`),
      );
    if (!declaration?.location) {
      return false;
    }
    await vscode.commands.executeCommand(
      "cInsight.activateTreeLocation",
      declaration,
      VIEWS.CALLERS,
    );
    return true;
  }

  expandCallHierarchyToDepth(
    direction: "incoming" | "outgoing",
    depth: number,
  ): Promise<void> {
    return this.expandCallHierarchy(direction, depth, false);
  }

  async restoreCallHierarchyDepths(
    state: CallHierarchySessionState | undefined,
  ): Promise<void> {
    if (!state) {
      return;
    }
    this.stopCallExpansion();
    this.expandedCallPaths.incoming.clear();
    this.expandedCallPaths.outgoing.clear();
    await Promise.all([
      this.lifecycle.get(VIEWS.CALLERS)?.collapseAll(),
      this.lifecycle.get(VIEWS.CALLEES)?.collapseAll(),
    ]);
    const maximumDepth = vscode.workspace
      .getConfiguration("cInsight.callHierarchy")
      .get<number>("maximumDepth", 10);
    const incomingDepth = Math.min(maximumDepth, state.incomingDepth);
    const outgoingDepth = Math.min(maximumDepth, state.outgoingDepth);
    const hasExactState =
      state.incomingExpandedPaths !== undefined ||
      state.outgoingExpandedPaths !== undefined;
    if (state.incomingExpandedPaths) {
      await this.restoreExpandedCallPaths(
        "incoming",
        state.incomingExpandedPaths,
      );
    } else if (incomingDepth > 0 && !hasExactState) {
      await this.expandCallHierarchy("incoming", incomingDepth, false);
    }
    if (state.outgoingExpandedPaths) {
      await this.restoreExpandedCallPaths(
        "outgoing",
        state.outgoingExpandedPaths,
      );
    } else if (outgoingDepth > 0 && !hasExactState) {
      await this.expandCallHierarchy("outgoing", outgoingDepth, false);
    }
    this.markResultsStale(vscode.l10n.t("restored from the previous session"));
  }

  updateStatus(
    state: string,
    details?: Array<{ label: string; description?: string }>,
  ): void {
    this.status.setRoots([
      {
        label: `clangd: ${state}`,
        icon: new vscode.ThemeIcon(
          state === "ready" ? "pass-filled" : state === "failed" ? "error" : "sync",
        ),
      },
      ...(details ?? []).map((detail) => ({
        ...detail,
        icon: new vscode.ThemeIcon("info"),
      })),
    ]);
  }

  updateSetup(): void {
    for (const tree of [this.context, this.callers, this.callees, this.references, this.symbols, this.status]) {
      const setup = (tree === this.symbols || tree === this.status) && !this.analysis.awaitingEngine ? undefined : this.analysis.setup;
      tree.setSetupRows(setup && [
        viewStatusNode(setup.message, "idle"),
        ...setup.actions.map(({ label, command }) =>
          viewStatusNode(label, "idle", { command: { command, title: label } })),
      ]);
    }
    this.preview.updateSetup();
  }

  clearContext(): void {
    this.displayed.delete("context");
    if (!this.referenceExplorer.isPinned) this.displayed.delete("references");
    if (!this.callViewState.pinned) { this.displayed.delete("callers"); this.displayed.delete("callees"); }
    this.currentPreferredLocation = undefined;
    this.context.setRoots([
      viewStatusNode(vscode.l10n.t("Place the cursor on a C/C++ symbol"), "idle"),
    ]);
    this.preview.clear();
    if (!this.referenceExplorer.isPinned) {
      this.referenceExplorer.clear();
    }
    if (!this.callViewState.pinned) {
      this.callers.setRoots([
        viewStatusNode(vscode.l10n.t("Place the cursor on a callable symbol"), "idle", {
          description: vscode.l10n.t("open Callers or run Show Incoming Calls to query"),
        }),
      ]);
      this.callees.setRoots([
        viewStatusNode(vscode.l10n.t("Place the cursor on a callable symbol"), "idle", {
          description: vscode.l10n.t("open Callees or run Show Outgoing Calls to query"),
        }),
      ]);
      this.callRootSignature = "";
      this.callRootDisplaySignature = "";
      this.setExpandedMacroTargetAvailable(false);
    }
  }

  async showExpandedMacroTargetCallers(): Promise<boolean> {
    const displayedRoot = this.callDataRoots(this.callers).find(
      (node) =>
        node.callNode?.macroCallerScope &&
        !node.callNode.expandedMacroTarget &&
        node.callDepth === 0,
    );
    if (!displayedRoot?.callNode?.macroCallerScope) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: The displayed Callers root is not a macro with an expanded function target."),
      );
      return false;
    }
    const expandedTarget = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: vscode.l10n.t("Resolving expanded macro target..."),
        cancellable: true,
      },
      (_progress, token) =>
        this.callRepository.resolveExpandedMacroTarget(
          displayedRoot.callNode!,
          token,
        ),
    );
    if (!expandedTarget) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight could not resolve a callable target from this macro's uses."),
      );
      return false;
    }
    this.stopCallExpansion();
    this.callTreeState.incoming.reset();
    this.expandedCallPaths.incoming.clear();
    const root = this.callTreeNode(
      expandedTarget,
      "incoming",
      [],
      0,
    );
    this.callResultsStaleReason.incoming = undefined;
    this.displayed.set("callers", previewOrigin(vscode.Uri.parse(expandedTarget.raw.uri),
      this.analysis.toVsRange(expandedTarget.raw.selectionRange).start, expandedTarget.raw.name));
    this.callers.setRoots(this.withCallBanner([root], "incoming"));
    this.setExpandedMacroTargetAvailable(false);
    void this.expandDefaultDepth("incoming");
    return true;
  }

  pinReferences(): void {
    this.referenceExplorer.setPinned(true);
    void vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.REFERENCES_PINNED,
      true,
    );
  }

  unpinReferences(): void {
    this.referenceExplorer.setPinned(false);
    void vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.REFERENCES_PINNED,
      false,
    );
  }

  pinCallHierarchy(): void {
    this.callViewState.pin(this.currentSymbolName);
    void vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.CALL_HIERARCHY_PINNED,
      true,
    );
  }

  unpinCallHierarchy(): void {
    this.callViewState.unpin();
    void vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.CALL_HIERARCHY_PINNED,
      false,
    );
  }

  markPinnedViewsStale(): void {
    const reason = vscode.l10n.t("the active source file changed");
    this.referenceExplorer.markSourceChanged(reason);
    const callReasonChanged = this.callResultsStaleReason.incoming !== reason || this.callResultsStaleReason.outgoing !== reason;
    this.callResultsStaleReason.incoming = this.callResultsStaleReason.outgoing = reason;
    const callPinChanged = this.callViewState.markStale();
    if (callReasonChanged || callPinChanged) {
      this.refreshCallBanners();
    }
  }

  markResultsStale(reason: string): void {
    this.referenceExplorer.markResultsStale(reason);
    if (this.callResultsStaleReason.incoming === reason && this.callResultsStaleReason.outgoing === reason) {
      return;
    }
    this.callResultsStaleReason.incoming = this.callResultsStaleReason.outgoing = reason;
    this.refreshCallBanners();
  }

  markCallHierarchyDirty(): void {
    this.stopCallExpansion();
    this.callRepository.markDirty();
    this.callHierarchyDirty = true;
  }

  invalidateCallHierarchy(): void {
    this.stopCallExpansion();
    this.callRepository.invalidate();
    this.callHierarchyDirty = false;
    this.callRootSignature = "";
    this.callRootDisplaySignature = "";
  }

  async promptExpandCallHierarchy(
    direction: "incoming" | "outgoing",
  ): Promise<void> {
    const configuration = vscode.workspace.getConfiguration(
      "cInsight.callHierarchy",
    );
    const maximumDepth = configuration.get<number>("maximumDepth", 10);
    const value = await vscode.window.showInputBox({
      title:
        direction === "incoming"
          ? vscode.l10n.t("Expand Callers to Depth")
          : vscode.l10n.t("Expand Callees to Depth"),
      value: String(
        Math.max(1, configuration.get<number>("defaultDepth", 1)),
      ),
      prompt: vscode.l10n.t("Enter a depth from 1 to {maximum}", { maximum: maximumDepth }),
      validateInput: (input) => {
        const depth = Number(input);
        return Number.isInteger(depth) && depth >= 1 && depth <= maximumDepth
          ? undefined
          : vscode.l10n.t("Enter an integer from 1 to {maximum}", { maximum: maximumDepth });
      },
    });
    if (value === undefined) {
      return;
    }
    await this.expandCallHierarchy(direction, Number(value), true);
  }

  private markCallExpansion(direction?: "incoming" | "outgoing"): void {
    this.lifecycle.get(VIEWS.CALLERS)?.setExpanding?.(direction === "incoming");
    this.lifecycle.get(VIEWS.CALLEES)?.setExpanding?.(direction === "outgoing");
  }

  stopCallExpansion(): void {
    if (this.callExpansion) this.markCallExpansion();
    this.callExpansion?.cancel();
    this.callExpansion?.dispose();
    this.callExpansion = undefined;
  }

  async searchCallHierarchy(
    direction: "incoming" | "outgoing",
  ): Promise<void> {
    const provider =
      direction === "incoming" ? this.callers : this.callees;
    const nodes = flattenLoadedCallNavigationNodes(provider.getRoots());
    if (nodes.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: No loaded call hierarchy nodes to search."),
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      nodes.map((node) => ({
        label: node.label,
        description: node.description,
        detail: node.location
          ? `${vscode.workspace.asRelativePath(node.location.uri)}:${node.location.range.start.line + 1}`
          : undefined,
        node,
      })),
      {
        title:
          direction === "incoming"
            ? vscode.l10n.t("Search Loaded Callers")
            : vscode.l10n.t("Search Loaded Callees"),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked) {
      return;
    }
    const view = this.lifecycle.get(
      direction === "incoming"
        ? VIEWS.CALLERS
        : VIEWS.CALLEES,
    );
    await view?.reveal(picked.node, {
      focus: true,
      select: true,
      expand: true,
    });
  }

  async findCallPath(
    direction: "incoming" | "outgoing",
  ): Promise<void> {
    const target = await vscode.window.showInputBox({
      title:
        direction === "incoming"
          ? vscode.l10n.t("Find a Caller Path")
          : vscode.l10n.t("Find a Callee Path"),
      prompt: vscode.l10n.t("Enter a target function name or qualified-name fragment"),
    });
    if (!target?.trim()) {
      return;
    }
    const roots = (
      direction === "incoming"
        ? this.callers.getRoots()
        : this.callees.getRoots()
    )
      .map((root) => root.callNode)
      .filter((node): node is CallNode => node !== undefined);
    if (roots.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: No call hierarchy root is available."),
      );
      return;
    }
    this.stopCallExpansion();
    const cancellation = new vscode.CancellationTokenSource();
    this.callExpansion = cancellation;
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t("C Insight: Searching {direction} paths to {target}", {
            direction: direction === "incoming" ? vscode.l10n.t("caller") : vscode.l10n.t("callee"),
            target: target.trim(),
          }),
          cancellable: true,
        },
        async (_progress, token) => {
          const subscription = token.onCancellationRequested(() =>
            cancellation.cancel(),
          );
          try {
            const config = vscode.workspace.getConfiguration(
              "cInsight.callHierarchy",
            );
            return await findCallPaths({
              roots,
              key: (node) => node.key,
              label: (node) =>
                `${node.raw.name} ${node.raw.detail ?? ""}`,
              target: target.trim(),
              neighbors: (node) =>
                this.callNeighbors(
                  direction,
                  node,
                  cancellation.token,
                ),
              maximumDepth: config.get<number>("pathSearchMaximumDepth", 8),
              maximumPaths: config.get<number>("pathSearchMaximumPaths", 20),
              maximumVisitedNodes: config.get<number>(
                "pathSearchMaximumNodes",
                2_000,
              ),
              isCancelled: () =>
                cancellation.token.isCancellationRequested,
            });
          } finally {
            subscription.dispose();
          }
        },
      );
      if (cancellation.token.isCancellationRequested) {
        return;
      }
      if (result.paths.length === 0) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("C Insight: No path to “{target}” was found within {count} visited nodes.", { target: target.trim(), count: result.visitedNodes }),
        );
        return;
      }
      const picked = await vscode.window.showQuickPick(
        result.paths.map((path) => {
          const destination = path[path.length - 1];
          return {
            label: path.map((node) => node.raw.name).join(" → "),
            description: vscode.l10n.t("{count} edges", { count: path.length - 1 }),
            detail: `${vscode.workspace.asRelativePath(vscode.Uri.parse(destination.raw.uri))}:${destination.raw.selectionRange.start.line + 1}`,
            destination,
          };
        }),
        {
          title: vscode.l10n.t("{count} call path(s){limited}", {
            count: result.paths.length,
            limited: result.truncated ? vscode.l10n.t(" (limited)") : "",
          }),
          matchOnDescription: true,
          matchOnDetail: true,
        },
      );
      if (picked) {
        await this.preview.showLocation(
          {
            uri: vscode.Uri.parse(picked.destination.raw.uri),
            range: this.analysis.toVsRange(
              picked.destination.raw.selectionRange,
            ),
          },
          direction === "incoming" ? "caller" : "callee-definition",
          picked.destination.raw.name,
          "selection",
        );
      }
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        throw error;
      }
    } finally {
      if (this.callExpansion === cancellation) {
        this.callExpansion = undefined;
        this.markCallExpansion();
      }
      cancellation.dispose();
    }
  }

  async exportCallHierarchy(
    direction: "incoming" | "outgoing",
    format: "text" | "json" | "mermaid",
  ): Promise<void> {
    const roots =
      direction === "incoming"
        ? this.callDataRoots(this.callers)
        : this.callDataRoots(this.callees);
    const uri = await vscode.window.showSaveDialog({
      title: vscode.l10n.t("Export {direction} as {format}", {
        direction: direction === "incoming" ? vscode.l10n.t("Callers") : vscode.l10n.t("Callees"),
        format: format.toUpperCase(),
      }),
      filters:
        format === "json"
          ? { JSON: ["json"] }
          : format === "mermaid"
            ? { Markdown: ["md"], Mermaid: ["mmd"] }
            : { Text: ["txt"] },
      saveLabel: vscode.l10n.t("Export"),
    });
    if (!uri) {
      return;
    }
    const rendered = renderHierarchyExport(
      roots.map(callExportNode),
      {
        relation: "call",
        direction: direction === "incoming" ? "callers" : "callees",
        edgeDirection:
          direction === "incoming" ? "child-to-parent" : "parent-to-child",
      },
      format,
    );
    const content =
      format === "mermaid" &&
      uri.path.toLocaleLowerCase().endsWith(".md")
        ? `\`\`\`mermaid\n${rendered}\n\`\`\`\n`
        : rendered;
    await writeExportWithinBudget(uri, content);
  }

  dispose(): void {
    this.stopCallExpansion();
    this.lifecycle.dispose();
  }

  private async expandDefaultDepth(
    manualDirection?: "incoming" | "outgoing",
  ): Promise<void> {
    const depth = vscode.workspace
      .getConfiguration("cInsight.callHierarchy")
      .get<number>("defaultDepth", 1);
    if (depth <= 0 || this.callRootSignature.length === 0) {
      return;
    }
    const directions = defaultCallExpansionDirections(
      {
        callers: this.isViewVisible(VIEWS.CALLERS),
        callees: this.isViewVisible(VIEWS.CALLEES),
      },
      manualDirection,
    );
    if (directions.length === 0) {
      return;
    }
    this.stopCallExpansion();
    const cancellation = new vscode.CancellationTokenSource();
    this.callExpansion = cancellation;
    try {
      for (const direction of directions) {
        if (cancellation.token.isCancellationRequested) break;
        this.markCallExpansion(direction);
        await this.expandDirection(direction, depth, cancellation.token, !manualDirection);
      }
    } catch {
      // Cursor movement and refreshes routinely cancel automatic expansion.
    } finally {
      if (this.callExpansion === cancellation) {
        this.callExpansion = undefined;
        this.markCallExpansion();
      }
      cancellation.dispose();
    }
  }

  private async expandCallHierarchy(
    direction: "incoming" | "outgoing",
    depth: number,
    announce: boolean,
  ): Promise<void> {
    this.stopCallExpansion();
    const cancellation = new vscode.CancellationTokenSource();
    this.callExpansion = cancellation;
    this.markCallExpansion(direction);
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t("C Insight: Expanding {direction} to depth {depth}", {
            direction: direction === "incoming" ? vscode.l10n.t("Callers") : vscode.l10n.t("Callees"),
            depth,
          }),
          cancellable: true,
        },
        async (_progress, token) => {
          const subscription = token.onCancellationRequested(() =>
            cancellation.cancel(),
          );
          try {
            await this.expandDirection(
              direction,
              depth,
              cancellation.token,
            );
          } finally {
            subscription.dispose();
          }
        },
      );
      if (announce && !cancellation.token.isCancellationRequested) {
        const cache = this.callRepository.stats(direction);
        void vscode.window.showInformationMessage(
          vscode.l10n.t("C Insight: Loaded {count} {direction} nodes; cache {hits} hits / {misses} misses.", {
            count: this.callTreeState[direction].loadedNodes,
            direction: direction === "incoming" ? vscode.l10n.t("caller") : vscode.l10n.t("callee"),
            hits: cache.hits,
            misses: cache.misses,
          }),
        );
        this.publishCallExpansionStatus(direction, depth, false);
      } else if (announce) {
        this.publishCallExpansionStatus(direction, depth, true);
      }
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        throw error;
      }
      if (announce) {
        this.publishCallExpansionStatus(direction, depth, true);
      }
    } finally {
      if (this.callExpansion === cancellation) {
        this.callExpansion = undefined;
        this.markCallExpansion();
      }
      cancellation.dispose();
    }
  }

  private publishCallExpansionStatus(
    direction: "incoming" | "outgoing",
    requestedDepth: number,
    cancelled: boolean,
  ): void {
    const configuration = vscode.workspace.getConfiguration(
      "cInsight.callHierarchy",
    );
    const maximumDepth = configuration.get<number>("maximumDepth", 10);
    const maximumNodes = this.maximumCallNodes();
    const reason = hierarchyExpansionStopReason({
      cancelled,
      loadedNodes: this.callTreeState[direction].loadedNodes,
      maximumNodes,
      requestedDepth,
      maximumDepth,
    });
    if (!reason) {
      return;
    }
    const message = hierarchyExpansionMessage(
      reason,
      maximumDepth,
      maximumNodes,
    );
    const provider =
      direction === "incoming" ? this.callers : this.callees;
    provider.setRoots([
      viewStatusNode(
        message.label,
        reason === "cancelled" ? "cancelled" : "limited",
        {
          description: message.description,
        contextValue: "hierarchyExpansionStatus",
        },
      ),
      ...provider
        .getRoots()
        .filter((node) => node.contextValue !== "hierarchyExpansionStatus"),
    ]);
  }

  private async expandDirection(
    direction: "incoming" | "outgoing",
    depth: number,
    token: vscode.CancellationToken,
    automatic = false,
  ): Promise<void> {
    const provider =
      direction === "incoming" ? this.callers : this.callees;
    const view = this.lifecycle.get(
      direction === "incoming"
        ? VIEWS.CALLERS
        : VIEWS.CALLEES,
    );
    const queue = [...provider.getRoots()];
    while (queue.length > 0 && !token.isCancellationRequested) {
      const node = queue.shift()!;
      if (
        node.callPath === undefined ||
        (node.loadChildren === undefined && node.children === undefined) ||
        (node.callDepth ?? 0) >= depth ||
        (this.callTreeState[direction].atLimit(this.maximumCallNodes()) && !(node.children && node.childrenRevision))
      ) {
        continue;
      }
      if (direction === "outgoing") {
        if (automatic) this.automaticCallees.add(node);
        else this.automaticCallees.delete(node);
      }
      provider.prepareExpansion(node);
      const children = await provider.getChildren(node);
      if (node.callPath) {
        this.expandedCallPaths[direction].add(node.callPath);
        if (direction === "outgoing" && !automatic) this.pendingCalleeValues.get(node)?.();
      }
      try {
        await view?.reveal(node, {
          expand: true,
          focus: false,
          select: false,
        });
      } catch {
        // A concurrent root refresh can make VS Code temporarily unable to
        // resolve an otherwise successfully loaded node. Keep the data and
        // exact expansion path; reveal is presentation-only.
      }
      queue.push(...children.filter((child) => child.callPath !== undefined));
    }
  }

  private async restoreExpandedCallPaths(
    direction: "incoming" | "outgoing",
    serializedPaths: string[],
  ): Promise<void> {
    const wanted = new Set(serializedPaths.slice(0, 500));
    if (wanted.size === 0) {
      return;
    }
    const provider =
      direction === "incoming" ? this.callers : this.callees;
    const view = this.lifecycle.get(
      direction === "incoming"
        ? VIEWS.CALLERS
        : VIEWS.CALLEES,
    );
    const queue = [...provider.getRoots()];
    while (
      queue.length > 0 &&
      !this.callTreeState[direction].atLimit(this.maximumCallNodes())
    ) {
      const node = queue.shift()!;
      if (!node.callPath || !wanted.has(node.callPath)) {
        continue;
      }
      const children = await provider.getChildren(node);
      this.expandedCallPaths[direction].add(node.callPath);
      await view?.reveal(node, {
        expand: true,
        focus: false,
        select: false,
      });
      for (const child of children) {
        if (
          child.callPath &&
          hasPathOrDescendant(wanted, child.callPath)
        ) {
          queue.push(child);
        }
      }
    }
  }

  private async callNeighbors(
    direction: "incoming" | "outgoing",
    node: CallNode,
    token: vscode.CancellationToken,
  ): Promise<CallNode[]> {
    if (direction === "incoming") {
      const calls = await this.callRepository.incoming(node, token);
      return calls.map((call) => this.analysis.callNode(call.from));
    }
    const calls = await this.callRepository.outgoing(node, token);
    return calls.map((call) => this.analysis.callNode(call.to));
  }

  private withCallBanner(
    roots: TreeNode[],
    direction: "incoming" | "outgoing",
  ): TreeNode[] {
    const banners: TreeNode[] = [];
    if (
      direction === "incoming" &&
      this.analysis.analysisEngine === "microsoft"
    ) {
      const mode = this.callRepository.incomingMode();
      banners.push({
        label: mode === "references"
          ? vscode.l10n.t("Microsoft Callers: References-based")
          : mode === "native"
            ? vscode.l10n.t("Microsoft Callers: Native Provider")
            : vscode.l10n.t("Microsoft Callers: Disabled"),
        description: mode === "references"
          ? vscode.l10n.t("approximate · avoids native Incoming Calls")
          : mode === "native"
            ? vscode.l10n.t("cpptools may be unstable for cross-file symbols")
            : undefined,
        icon: new vscode.ThemeIcon(
          mode === "references" ? "shield" : mode === "native" ? "warning" : "circle-slash",
        ),
        contextValue: "microsoftCallersModeStatus",
      });
    }
    const stale = this.callResultsStaleReason[direction];
    if (stale) {
      banners.push(viewStatusNode(vscode.l10n.t("Results are stale"), "stale", {
        description: stale,
        tooltip: vscode.l10n.t("These results predate: {reason}. Run the query again to refresh them.", { reason: stale }),
        contextValue: "analysisStaleStatus",
      }));
    }
    return [...banners, ...roots];
  }

  private refreshCallBanners(): void {
    const callerRoots = this.callDataRoots(this.callers);
    const calleeRoots = this.callDataRoots(this.callees);
    this.callers.setRoots(this.withCallBanner(callerRoots, "incoming"));
    this.callees.setRoots(this.withCallBanner(calleeRoots, "outgoing"));
  }

  private setExpandedMacroTargetAvailable(available: boolean): void {
    this.expandedMacroTargetAvailable = available;
    void vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.CALLERS_EXPANDED_MACRO_TARGET_AVAILABLE,
      available,
    );
  }

  private callDataRoots(provider: MutableTreeProvider): TreeNode[] {
    return provider
      .getRoots()
      .filter(
        (node) =>
          node.contextValue !== "microsoftCallersModeStatus" &&
          node.contextValue !== "analysisStaleStatus" &&
          node.contextValue !== "hierarchyExpansionStatus",
      );
  }

  private preferredLocation(
    definitions: LocationResult[],
    declarations: LocationResult[],
    root?: CallNode,
  ): PreferredFunctionLocation<LocationResult> | undefined {
    const fallback = root
      ? {
          uri: vscode.Uri.parse(root.raw.uri),
          range: this.analysis.toVsRange(root.raw.selectionRange),
        }
      : undefined;
    return preferredFunctionLocation(definitions, declarations, fallback);
  }

  private updateCallRootPresentation(
    presentation: PreferredFunctionLocation<LocationResult> | undefined,
  ): void {
    if (!presentation) {
      return;
    }
    for (const provider of [this.callers, this.callees]) {
      const root = this.callDataRoots(provider)
        .find((node) => node.callNode && node.callDepth === 0);
      if (
        root &&
        !root.callNode?.expandedMacroTarget &&
        !(provider === this.callees && root.callNode?.macroCallerScope)
      ) {
        this.applyCallRootPresentation(root, presentation);
        if (provider === this.callers) {
          this.refreshCallerDeclarationChildren(root);
        }
        provider.refresh(root);
      }
    }
  }

  private updateCallerRootSymbolLocations(
    definitions: LocationResult[],
    declarations: LocationResult[],
  ): void {
    const root = this.callDataRoots(this.callers)
      .find((node) => node.callNode && node.callDepth === 0);
    if (!root) {
      return;
    }
    if (
      root.callNode?.macroCallerScope &&
      root.callNode.expandedMacroTarget
    ) {
      return;
    }
    root.callSymbolLocations = { definitions, declarations };
    this.refreshCallerDeclarationChildren(root);
    this.callers.refresh(root);
  }

  private refreshCallerDeclarationChildren(owner: TreeNode): void {
    if (!owner.children || !owner.callNode || owner.callNode.localOwner || !owner.callSymbolLocations) {
      return;
    }
    const semanticChildren = owner.children.filter(
      (child) => child.callSupplement !== "call-declaration",
    );
    owner.children = [
      ...this.callerDeclarationNodes(
        owner,
        owner.callNode,
        owner.callSymbolLocations,
      ),
      ...semanticChildren,
    ];
  }

  private applyCallRootPresentation(
    node: TreeNode,
    presentation: PreferredFunctionLocation<LocationResult>,
  ): void {
    const scope = node.callNode?.macroCallerScope;
    const macroReferences = scope && !node.callNode?.expandedMacroTarget;
    const anchor = macroReferences ? macroCallerAnchor(scope) : undefined;
    const location = anchor
      ? { uri: vscode.Uri.parse(anchor.uri), range: this.analysis.toVsRange(anchor.range) }
      : presentation.location;
    const kind = node.callNode?.localOwner ? "definition" : presentation.kind;
    const target = `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`;
    node.location = location;
    node.previewMode = macroReferences && scope.definitions.length === 0
      ? "reference" : kind === "definition" ? "definition" : "declaration";
    node.previewTitle = node.label;
    if (node.callNode?.macroCallerScope && !node.callNode.expandedMacroTarget) {
      const expandedTargetName =
        node.callNode.macroCallerScope.expandedTargetName;
      node.description = expandedTargetName
        ? vscode.l10n.t(
            "Macro uses · expands to {target} · {location}",
            { target: expandedTargetName, location: target },
          )
        : vscode.l10n.t(
            "Macro uses · expanded target resolved on demand · {location}",
            { location: target },
          );
      node.tooltip = expandedTargetName
        ? vscode.l10n.t(
            "Callers are derived from references to macro {name}. Use Show Expanded Function Callers to query {target} instead.",
            {
              name: node.callNode.macroCallerScope.name,
              target: expandedTargetName,
            },
          )
        : vscode.l10n.t(
            "Callers are derived from references to macro {name}. Show Expanded Function Callers resolves a callable target from an actual macro use only when requested.",
            { name: node.callNode.macroCallerScope.name },
          );
      return;
    }
    node.description = kind === "definition"
      ? vscode.l10n.t("Definition · {location}", { location: target })
      : vscode.l10n.t("Declaration fallback · {location}", { location: target });
    node.tooltip = kind === "definition"
      ? `${location.uri.fsPath}:${location.range.start.line + 1}`
      : vscode.l10n.t("A function definition is not available yet. Using the provider declaration at {location}.", { location: `${location.uri.fsPath}:${location.range.start.line + 1}` });
  }

  private noCallsNode(
    direction: "incoming" | "outgoing",
    node?: CallNode,
  ): TreeNode {
    const noun = direction === "incoming" ? "callers" : "callees";
    if (
      direction === "incoming" &&
      node?.macroCallerScope &&
      !node.expandedMacroTarget
    ) {
      return viewStatusNode(
        vscode.l10n.t("No uses of macro {name} found", {
          name: node.macroCallerScope.name,
        }),
        "empty",
      );
    }
    const referencesBasedMicrosoftCallers =
      direction === "incoming" &&
      this.analysis.analysisEngine === "microsoft" &&
      this.callRepository.incomingMode() === "references";
    return viewStatusNode(
        referencesBasedMicrosoftCallers
          ? microsoftEmptyCallersMessage(
              node ? this.callRepository.incomingEvidence(node) : undefined,
            )
          : this.reliability.level === "reliable"
          ? vscode.l10n.t("No {direction} found", { direction: noun === "callers" ? vscode.l10n.t("callers") : vscode.l10n.t("callees") })
          : vscode.l10n.t("No {direction} found yet — results may be incomplete", { direction: noun === "callers" ? vscode.l10n.t("callers") : vscode.l10n.t("callees") }),
      "empty",
    );
  }

  private maximumCallNodes(): number {
    return vscode.workspace
      .getConfiguration("cInsight.callHierarchy")
      .get<number>("maximumNodes", 2_000);
  }

  private callTreeNode(
    node: CallNode,
    direction: "incoming" | "outgoing",
    ancestors: string[],
    depth: number,
    presentation?: PreferredFunctionLocation<LocationResult>,
    symbolLocations?: CallSymbolLocations,
  ): TreeNode {
    const providerLocation: LocationResult = {
      uri: vscode.Uri.parse(node.raw.uri),
      range: this.analysis.toVsRange(node.raw.selectionRange),
    };
    const macroReferences =
      direction === "incoming" &&
      Boolean(node.macroCallerScope) &&
      !node.expandedMacroTarget;
    const macroDefinition = macroReferences
      ? macroCallerAnchor(node.macroCallerScope!)
      : undefined;
    const location =
      (macroDefinition
        ? {
            uri: vscode.Uri.parse(macroDefinition.uri),
            range: this.analysis.toVsRange(macroDefinition.range),
          }
        : presentation?.location ?? providerLocation);
    const recursion = recursionKind(node.key, ancestors);
    const recursive = recursion !== undefined;
    const { duplicate } = this.callTreeState[direction].record(
      node.key,
      recursive,
    );
    const maximumDepth = vscode.workspace
      .getConfiguration("cInsight.callHierarchy")
      .get<number>("maximumDepth", 10);
    const atDepthLimit = depth >= maximumDepth;
    if (atDepthLimit) logger.compact("CallHierarchy", "depth", () => `Depth limit reached depth=${depth} maximum=${maximumDepth}`);
    const root: TreeNode = {
      id: `${direction}:${ancestors.join(">")}:${node.key}`,
      label: macroReferences
        ? node.macroCallerScope!.name
        : node.raw.name,
      description: `${
        recursive
          ? recursion === "direct"
            ? "direct recursion"
            : "indirect recursion"
          : duplicate
            ? `duplicate · ${node.raw.detail || vscode.workspace.asRelativePath(location.uri)}`
            : `${node.raw.detail || vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`
      }${atDepthLimit ? " · max depth" : ""}`,
      tooltip: node.raw.detail,
      location,
      callKey: node.key,
      callDepth: depth,
      callNode: node,
      callPath: [...ancestors, node.key].join("\u0000"),
      callSymbolLocations:
        direction === "incoming" ? symbolLocations : undefined,
      icon: new vscode.ThemeIcon(
        recursive
          ? "debug-restart"
          : macroReferences
            ? "symbol-constant"
            : "symbol-method",
      ),
      contextValue:
        macroReferences && depth === 0 ? "macroCallerRoot" : undefined,
      callRelationship: macroReferences ? "macro-use" : undefined,
      collapsibleState: recursive
        ? vscode.TreeItemCollapsibleState.None
        : atDepthLimit
          ? vscode.TreeItemCollapsibleState.None
        : vscode.TreeItemCollapsibleState.Collapsed,
    };
    if (!recursive && !atDepthLimit) {
      this.installCallChildren(root, () => this.loadCallChildren(
        root,
        node,
        direction,
        [...ancestors, node.key],
        depth + 1,
      ), direction);
    }
    if (depth === 0 && presentation) {
      this.applyCallRootPresentation(root, presentation);
    } else if (depth === 0 && macroReferences) {
      this.applyCallRootPresentation(root, {
        location,
        kind: "definition",
      });
    }
    return root;
  }

  private installCallChildren(
    owner: TreeNode,
    load: () => Promise<TreeNode[]>,
    direction: "incoming" | "outgoing",
  ): void {
    if (this.analysis.analysisEngine !== "builtin") {
      owner.loadChildren = load;
      return;
    }
    owner.childrenRevision = () => this.analysis.sourceIndexStatus?.generation;
    owner.loadChildren = () => {
      if (owner.children) {
        this.releaseCallChildren(owner, direction);
        owner.callSymbolLocations = undefined;
      }
      return load();
    };
  }

  private releaseCallChildren(
    owner: TreeNode,
    direction: "incoming" | "outgoing",
  ): void {
    const contribution = this.callChildContributions.get(owner);
    if (contribution) {
      this.callTreeState[direction].release(contribution.count, contribution.keys);
      this.callChildContributions.delete(owner);
    }
    for (const child of owner.children ?? []) {
      this.releaseCallChildren(child, direction);
    }
  }

  private async loadCallChildren(
    owner: TreeNode,
    node: CallNode,
    direction: "incoming" | "outgoing",
    ancestors: string[],
    depth: number,
  ): Promise<TreeNode[]> {
    const atNodeLimit = this.callTreeState[direction].atLimit(
      this.maximumCallNodes(),
    );
    if (direction === "outgoing" && atNodeLimit) {
      return [limitNode(vscode.l10n.t("Call hierarchy node limit reached"))];
    }
    if (direction === "incoming") {
      const macroReferences =
        Boolean(node.macroCallerScope) && !node.expandedMacroTarget;
      const [callsResult, symbolLocations] = await Promise.all([
        atNodeLimit
          ? Promise.resolve({ limited: true } as const)
          : this.callRepository.incomingResult(
              node,
              this.callExpansion?.token,
            ).then(
              (result) => ({ result } as const),
              (error: unknown) => ({ error } as const),
            ),
        macroReferences || node.localOwner
          ? Promise.resolve(undefined)
          : this.loadCallerSymbolLocations(owner, node),
      ]);
      const declarationNodes = symbolLocations
        ? this.callerDeclarationNodes(owner, node, symbolLocations)
        : [];
      if ("limited" in callsResult) {
        return [
          ...declarationNodes,
          limitNode(vscode.l10n.t("Call hierarchy node limit reached")),
        ];
      }
      if ("error" in callsResult) {
        return [
          ...declarationNodes,
          this.callQueryError("Callers", callsResult.error),
        ];
      }
      const incoming = callsResult.result;
      if (incoming.macroScope) {
        const occurrences = this.projectIncomingOccurrences(incoming.calls);
        const unmapped = incoming.macroScope.unmappedReferences.map(
          (location, index): TreeNode => ({
            id: [
              "incoming",
              "macro-use",
              incoming.macroScope!.name,
              location.uri.toString(),
              location.range.start.line,
              location.range.start.character,
              index,
            ].join(":"),
            label: incoming.macroScope!.name,
            description: vscode.l10n.t(
              "macro reference · {location}",
              {
                location: `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`,
              },
            ),
            tooltip: `${location.uri.fsPath}:${location.range.start.line + 1}`,
            location,
            previewMode: "reference",
            previewTitle: incoming.macroScope!.name,
            callSupplement: "macro-use",
            callRelationship: "macro-use",
            icon: new vscode.ThemeIcon("symbol-constant"),
          }),
        );
        const children = this.materializeCallOccurrences(
          owner,
          occurrences,
          direction,
          ancestors,
          depth,
          unmapped,
          undefined,
          true,
        );
        return children.length > 0
          ? children
          : [this.noCallsNode("incoming", node)];
      }
      if (incoming.memberScope) {
        const sameOccurrences = this.projectIncomingOccurrences(
          incoming.memberScope.sameVariable,
        );
        const otherOccurrences = this.projectIncomingOccurrences(
          incoming.memberScope.otherVariable,
        );
        const unresolvedOccurrences = this.projectIncomingOccurrences(
          incoming.memberScope.unresolvedVariable,
        );
        const sameChildren = this.materializeCallOccurrences(
          owner,
          sameOccurrences,
          direction,
          ancestors,
          depth,
          [],
          "same-variable",
        );
        const otherChildren = this.materializeCallOccurrences(
          owner,
          otherOccurrences,
          direction,
          ancestors,
          depth,
          [],
          "other-variable",
        );
        const unresolvedChildren = this.materializeCallOccurrences(
          owner,
          unresolvedOccurrences,
          direction,
          ancestors,
          depth,
          [],
          "unresolved-variable",
        );
        const scopedChildren: TreeNode[] = [];
        if (incoming.memberScope.anchorName) {
          scopedChildren.push(this.memberCallerScopeHeading(
            vscode.l10n.t("Selected variable: {name}", {
              name: incoming.memberScope.anchorName,
            }),
            vscode.l10n.t("{count} direct accesses", {
              count: sameOccurrences.length,
            }),
            vscode.l10n.t("These accesses use the selected variable and the same member path."),
            "symbol-variable",
          ));
          scopedChildren.push(...sameChildren);
        }
        if (otherChildren.length > 0) {
          scopedChildren.push(this.memberCallerScopeHeading(
            vscode.l10n.t("Other variables or member paths"),
            vscode.l10n.t("{count} semantic accesses", {
              count: otherOccurrences.length,
            }),
            vscode.l10n.t("These accesses resolve to the same member but not to the selected variable and member path."),
            "symbol-field",
          ));
          scopedChildren.push(...otherChildren);
        }
        if (unresolvedChildren.length > 0) {
          scopedChildren.push(this.memberCallerScopeHeading(
            vscode.l10n.t("Variable instance could not be determined"),
            vscode.l10n.t("{count} possible accesses", {
              count: unresolvedOccurrences.length,
            }),
            vscode.l10n.t("These field accesses use an expression that cannot be tied to the selected simple variable."),
            "question",
          ));
          scopedChildren.push(...unresolvedChildren);
        }
        if (
          sameChildren.length === 0 &&
          otherChildren.length === 0 &&
          unresolvedChildren.length === 0
        ) {
          scopedChildren.push(this.noCallsNode("incoming", node));
        }
        return [...declarationNodes, ...scopedChildren];
      }
      const occurrences = this.projectIncomingOccurrences(incoming.calls, incoming.localDefinition);
      const children = this.materializeCallOccurrences(
        owner,
        occurrences,
        direction,
        ancestors,
        depth,
        [],
      );
      return [
        ...declarationNodes,
        ...(children.length > 0
          ? children
          : [this.noCallsNode("incoming", node)]),
      ];
    }
    try {
      const calls = await this.callRepository.outgoing(
        node,
        this.callExpansion?.token,
      );
      const project = (relations: CallHierarchyOutgoingCall[]) => projectCallOccurrences(
        relations.map((call) => {
          const callee = this.analysis.callNode(call.to);
          return {
            semanticKey: callee.key,
            callSiteUri: node.raw.uri,
            ranges: call.fromRanges,
            fallbackUri: callee.raw.uri,
            fallbackRange: callee.raw.selectionRange,
            value: callee,
          };
        }),
      );
      const unresolved = await this.unresolvedIndirectCallNodes(
        node,
        calls.flatMap((call) => call.fromRanges),
      );
      const render = (relations: CallHierarchyOutgoingCall[]) => {
        const children = this.materializeCallOccurrences(
          owner, project(relations), direction, ancestors, depth, unresolved,
        );
        return children.length ? children : [this.noCallsNode("outgoing")];
      };
      const first = render(calls);
      if (this.analysis.analysisEngine === "microsoft" && owner.callPath) {
        this.deferFunctionValues(owner, node, calls, first, render);
      }
      return first;
    } catch (error) {
      return [this.callQueryError("Callees", error)];
    }
  }

  private deferFunctionValues(
    owner: TreeNode, node: CallNode, native: CallHierarchyOutgoingCall[], first: TreeNode[],
    render: (calls: CallHierarchyOutgoingCall[]) => TreeNode[],
  ): void {
    const current = () => {
      if (this.automaticCallees.has(owner) || !this.isViewVisible(VIEWS.CALLEES) || this.callHierarchyDirty || !this.callRootSignature ||
          !owner.callPath || !this.expandedCallPaths.outgoing.has(owner.callPath) || owner.children !== first) return false;
      let root = owner;
      while (root.parent) {
        if (!root.parent.children?.includes(root)) return false;
        root = root.parent;
      }
      return this.callees.getRoots().includes(root);
    };
    let pending = false;
    const start = () => {
      if (pending || !current()) return;
      pending = true;
      void this.callRepository.microsoftFunctionValues(node, native, current).then(result => {
        pending = false;
        if (!current()) return;
        this.pendingCalleeValues.delete(owner);
        if (!result.additions.length && !result.partial) return;
        const held = this.callChildContributions.get(owner);
        if (held) {
          this.callTreeState.outgoing.release(held.count, held.keys);
          this.callChildContributions.delete(owner);
        }
        // Keep loaded descendants and in-flight child queries on unchanged rows.
        const previous = new Map(first.filter(child => child.id).map(child => [child.id, child]));
        const next = render(native.concat(result.additions)).map(child => {
          const old = previous.get(child.id);
          if (!old || old.callPath !== child.callPath) return child;
          previous.delete(child.id);
          old.description = child.description;
          return old;
        });
        for (const removed of previous.values()) this.releaseCallChildren(removed, "outgoing");
        if (result.partial) next.push(viewStatusNode(vscode.l10n.t("Function reference lookup incomplete"), "limited"));
        for (const child of next) child.parent = owner;
        owner.children = next;
        this.callees.refresh(owner);
      });
    };
    this.pendingCalleeValues.set(owner, start);
    // The provider installs children after this loader returns; expansion may precede or follow it.
    setImmediate(start);
  }

  private projectIncomingOccurrences(
    calls: IncomingCallResult["calls"],
    definition?: IncomingCallResult["localDefinition"],
  ): CallOccurrence<CallNode>[] {
    const owner = definition && this.analysis.callNode(definition.owner);
    return projectCallOccurrences(
      calls.map((call) => {
        const caller = this.analysis.callNode(call.from);
        return {
          semanticKey: caller.key,
          callSiteUri: call.from.uri,
          ranges: call.fromRanges,
          fallbackUri: caller.raw.uri,
          fallbackRange: caller.raw.selectionRange,
          value: caller,
        };
      }),
      owner && definition ? { semanticKey: owner.key, uri: owner.raw.uri, range: definition.range, value: owner } : undefined,
    );
  }

  private memberCallerScopeHeading(
    label: string,
    description: string,
    tooltip: string,
    icon: string,
  ): TreeNode {
    return {
      label,
      description,
      tooltip,
      icon: new vscode.ThemeIcon(icon),
      contextValue: "memberCallerScopeHeading",
      callSupplement: "member-scope-heading",
      collapsibleState: vscode.TreeItemCollapsibleState.None,
    };
  }

  private async loadCallerSymbolLocations(
    owner: TreeNode,
    node: CallNode,
  ): Promise<CallSymbolLocations | undefined> {
    if (owner.callSymbolLocations) {
      return owner.callSymbolLocations;
    }
    try {
      const locations = await this.callRepository.symbolLocations(
        node,
        this.callExpansion?.token,
      );
      owner.callSymbolLocations = locations;
      return locations;
    } catch {
      return undefined;
    }
  }

  private callerDeclarationNodes(
    owner: TreeNode,
    node: CallNode,
    locations: CallSymbolLocations,
  ): TreeNode[] {
    const providerLocation: LocationResult = {
      uri: vscode.Uri.parse(node.raw.uri),
      range: this.analysis.toVsRange(node.raw.selectionRange),
    };
    const declarations = independentDeclarationLocations(
      locations.definitions,
      locations.declarations,
      owner.location,
      providerLocation,
    );
    return declarations.map((location, index) => {
      const target = `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`;
      const ordinal = index + 1;
      const label = declarations.length === 1
        ? vscode.l10n.t("{name} · Declaration", { name: node.raw.name })
        : vscode.l10n.t("{name} · Declaration {ordinal}/{total}", {
            name: node.raw.name,
            ordinal,
            total: declarations.length,
          });
      return {
        id: [
          "incoming",
          "declaration",
          owner.callPath ?? owner.id ?? node.key,
          location.uri.toString(),
          location.range.start.line,
          location.range.start.character,
        ].join(":"),
        label,
        description: target,
        tooltip: vscode.l10n.t("Declaration of {name} at {location}", {
          name: node.raw.name,
          location: `${location.uri.fsPath}:${location.range.start.line + 1}`,
        }),
        location,
        previewMode: "declaration",
        previewTitle: node.raw.name,
        callSupplement: "call-declaration",
        icon: new vscode.ThemeIcon("go-to-file"),
      };
    });
  }

  private materializeCallOccurrences(
    owner: TreeNode,
    occurrences: CallOccurrence<CallNode>[],
    direction: "incoming" | "outgoing",
    ancestors: string[],
    depth: number,
    additionalNodes: TreeNode[],
    occurrenceScope?: MemberCallerOccurrenceScope,
    macroUse = false,
  ): TreeNode[] {
    const candidates: CallChildCandidate[] = [
      ...occurrences.map((occurrence): CallChildCandidate => ({
        kind: "occurrence",
        occurrence,
      })),
      ...additionalNodes.map((node): CallChildCandidate => ({
        kind: "additional",
        node,
      })),
    ].sort(compareCallChildCandidates);
    const remaining = this.callTreeState[direction].remaining(
      this.maximumCallNodes(),
    );
    const definition = candidates[0]?.kind === "occurrence" && candidates[0].occurrence.definition;
    const visible = candidates.slice(0, remaining + (definition ? 1 : 0));
    const charged = visible.length - (definition ? 1 : 0);
    const states = new Map<string, CallOccurrenceGroupState>();
    for (const candidate of visible) {
      if (candidate.kind !== "occurrence") {
        continue;
      }
      const { semanticKey } = candidate.occurrence;
      if (states.has(semanticKey)) {
        continue;
      }
      const recursion = recursionKind(semanticKey, ancestors);
      states.set(semanticKey, {
        recursion,
        duplicate: this.callTreeState[direction].observe(
          semanticKey,
          recursion !== undefined,
        ),
      });
    }
    this.callTreeState[direction].consume(charged);
    if (owner.childrenRevision || (direction === "outgoing" && this.analysis.analysisEngine === "microsoft")) {
      const previous = this.callChildContributions.get(owner);
      this.callChildContributions.set(owner, {
        count: (previous?.count ?? 0) + charged,
        keys: [...(previous?.keys ?? []), ...states.keys()],
      });
    }
    const children = visible.map((candidate) =>
      candidate.kind === "additional"
        ? candidate.node
        : this.callOccurrenceNode(
            candidate.occurrence,
            direction,
            ancestors,
            depth,
            states.get(candidate.occurrence.semanticKey)!,
            occurrenceScope,
            macroUse,
          ),
    );
    if (visible.length < candidates.length) {
      children.push(limitNode(vscode.l10n.t("Call hierarchy node limit reached")));
    }
    return children;
  }

  private callOccurrenceNode(
    occurrence: CallOccurrence<CallNode>,
    direction: "incoming" | "outgoing",
    ancestors: string[],
    depth: number,
    state: CallOccurrenceGroupState,
    occurrenceScope?: MemberCallerOccurrenceScope,
    macroUse = false,
  ): TreeNode {
    const uri = vscode.Uri.parse(occurrence.uri);
    const location: LocationResult = {
      uri,
      range: this.analysis.toVsRange(occurrence.range),
    };
    const maximumDepth = vscode.workspace
      .getConfiguration("cInsight.callHierarchy")
      .get<number>("maximumDepth", 10);
    const atDepthLimit = depth >= maximumDepth;
    if (atDepthLimit) logger.compact("CallHierarchy", "depth", () => `Depth limit reached depth=${depth} maximum=${maximumDepth}`);
    const recursive = state.recursion !== undefined;
    const expandable = occurrence.canonical && !recursive && !atDepthLimit;
    const status = recursive
      ? state.recursion === "direct"
        ? "direct recursion"
        : "indirect recursion"
      : occurrence.canonical && state.duplicate
        ? "duplicate"
        : undefined;
    const description = occurrence.fallback
      ? [
          vscode.l10n.t("call location unavailable"),
          `${vscode.workspace.asRelativePath(uri)}:${location.range.start.line + 1}`,
          status,
          atDepthLimit ? "max depth" : undefined,
        ]
      : [
          `${vscode.workspace.asRelativePath(uri)}:${location.range.start.line + 1}`,
          occurrence.definition ? undefined : occurrenceScope
            ? vscode.l10n.t("access {ordinal}/{total}", {
                ordinal: occurrence.ordinal,
                total: occurrence.total,
              })
            : macroUse
              ? vscode.l10n.t("macro use {ordinal}/{total}", {
                  ordinal: occurrence.ordinal,
                  total: occurrence.total,
                })
              : vscode.l10n.t("site {ordinal}/{total}", {
                ordinal: occurrence.ordinal,
                total: occurrence.total,
              }),
          status,
          atDepthLimit ? "max depth" : undefined,
        ];
    const node: TreeNode = {
      id: `${direction}:occurrence:${ancestors.join(">")}:${occurrence.id}`,
      label: occurrence.definition
        ? vscode.l10n.t("{name} · Definition", { name: occurrence.value.raw.name })
        : occurrence.value.raw.name,
      description: description.filter(Boolean).join(" · "),
      tooltip: occurrence.fallback
        ? vscode.l10n.t("The analysis engine returned this relationship without a call-site range. The definition location is shown instead.")
        : `${uri.fsPath}:${location.range.start.line + 1}`,
      location,
      previewMode:
        occurrence.fallback && direction === "outgoing"
          ? "callee-definition"
          : direction === "incoming"
            ? "caller"
            : "callee-call-site",
      previewTitle: occurrence.value.raw.name,
      callKey: occurrence.semanticKey,
      callSupplement: occurrence.definition ? "local-definition" : undefined,
      callDepth: depth,
      callNode: occurrence.canonical ? occurrence.value : undefined,
      callOccurrenceScope: occurrenceScope,
      callRelationship: macroUse ? "macro-use" : undefined,
      callPath: expandable
        ? [...ancestors, occurrence.semanticKey].join("\u0000")
        : undefined,
      icon: new vscode.ThemeIcon(recursive ? "debug-restart" : "symbol-method"),
      collapsibleState: expandable
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    };
    if (expandable) {
      this.installCallChildren(node, () => this.loadCallChildren(
        node,
        occurrence.value,
        direction,
        [...ancestors, occurrence.semanticKey],
        depth + 1,
      ), direction);
    }
    if (!occurrence.fallback) {
      node.resolveVisible = () => this.enrichCallOccurrenceNode(node);
    }
    return node;
  }

  private callQueryError(noun: "Callers" | "Callees", error: unknown): TreeNode {
    const unsupported = error instanceof UnsupportedClangdFeatureError;
    return viewStatusNode(
      unsupported ? error.message : vscode.l10n.t("{direction} query failed", { direction: noun === "Callers" ? vscode.l10n.t("Callers") : vscode.l10n.t("Callees") }),
      "error",
      {
        description: unsupported ? vscode.l10n.t("clangd 20 or newer is required") : String(error),
        tooltip: unsupported
          ? vscode.l10n.t("Set cInsight.clangd.path to a clangd 20+ executable and restart clangd.")
          : String(error),
      },
    );
  }

  private async unresolvedIndirectCallNodes(
    caller: CallNode,
    resolvedRanges: CallHierarchyOutgoingCall["fromRanges"],
  ): Promise<TreeNode[]> {
    const uri = vscode.Uri.parse(caller.raw.uri);
    const firstLine = caller.raw.range.start.line;
    const finalLine = Math.min(caller.raw.range.end.line, firstLine + 1_999);
    const lines = await Promise.all(
      Array.from(
        { length: Math.max(0, finalLine - firstLine + 1) },
        (_, offset) => this.sourceLines.line(uri, firstLine + offset, caller.raw.range),
      ),
    );
    return findExplicitIndirectCalls(
      lines.map((line) => line ?? ""),
      firstLine,
    )
      .filter(
        (call) =>
          !resolvedRanges.some(
            (range) =>
              call.line >= range.start.line &&
              call.line <= range.end.line &&
              (call.line !== range.start.line ||
                call.character >= range.start.character) &&
              (call.line !== range.end.line ||
                call.character <= range.end.character),
          ),
      )
      .map((call) => ({
        label: `Unresolved indirect call · Line ${call.line + 1}`,
        description:
          `${call.kind.replaceAll("-", " ")} · syntax evidence`,
        tooltip:
          `${uri.fsPath}:${call.line + 1}\n${call.expression}\n` +
          "Target unresolved: clangd returned no matching outgoing-call target. C Insight does not guess runtime targets.",
        location: {
          uri,
          range: new vscode.Range(
            call.line,
            call.character,
            call.line,
            call.character + Math.max(1, call.expression.length),
          ),
        },
        previewMode: "callee-call-site",
        previewTitle: "Unresolved indirect call",
        icon: new vscode.ThemeIcon("question"),
        contextValue: "unresolvedIndirectCall",
      }));
  }

  private locationNode(
    location: LocationResult,
    label: string,
    previewMode: PreviewMode,
  ): TreeNode {
    const node: TreeNode = {
      label,
      description: `${vscode.workspace.asRelativePath(location.uri)}:${location.range.start.line + 1}`,
      tooltip: location.uri.fsPath,
      location,
      previewMode,
      icon: new vscode.ThemeIcon("go-to-file"),
    };
    node.resolveVisible = () => this.enrichSourceNode(node);
    return node;
  }

  private symbolNode(
    uri: vscode.Uri,
    symbol: LspSymbol,
    depth: number,
    order: { value: number },
    parent?: TreeNode,
  ): TreeNode {
    if ("location" in symbol) {
      const info = symbol as SymbolInformation;
      const location = this.analysis.toVsLocation(info.location);
      const iconId = symbolKindIconId(info.kind);
      const node: TreeNode = {
        id: documentSymbolId(location, info.kind, info.name, order.value++),
        label: info.name,
        filterText: info.name,
        description: info.containerName,
        icon: new vscode.ThemeIcon(iconId),
        location,
        previewMode: "definition",
        previewTitle: info.name,
        contextValue: "documentSymbolLocation",
        parent,
      };
      this.trackDocumentSymbol(node, location.range, depth, iconId, order.value, info.kind);
      return node;
    }
    const document = symbol as DocumentSymbol;
    const location = {
      uri,
      range: this.analysis.toVsRange(document.selectionRange),
    };
    const iconId = symbolKindIconId(document.kind);
    const node: TreeNode = {
      id: documentSymbolId(location, document.kind, document.name, order.value++),
      label: document.name,
      filterText: document.name,
      description: document.detail,
      icon: new vscode.ThemeIcon(iconId),
      location,
      previewMode: "definition",
      previewTitle: document.name,
      contextValue: "documentSymbolLocation",
      parent,
    };
    this.trackDocumentSymbol(
      node,
      this.analysis.toVsRange(document.range),
      depth,
      iconId,
      order.value,
      document.kind,
    );
    node.children = document.children?.map((child) =>
      this.symbolNode(uri, child, depth + 1, order, node));
    return node;
  }

  private trackDocumentSymbol(
    node: TreeNode,
    range: vscode.Range,
    depth: number,
    iconId: string,
    order: number,
    kind: number,
  ): void {
    this.documentSymbolCandidates.push({
      value: node,
      range: {
        startLine: range.start.line,
        endLine: range.end.line,
      },
      depth,
      order,
    });
    this.documentSymbolPresentation.set(node, {
      description: node.description,
      iconId,
      kind,
      order,
    });
  }

  private clearDocumentSymbolFocus(refresh: boolean): void {
    this.documentSymbolFollows.forEach(follow => follow.cancel());
    const previous = this.focusedDocumentSymbol;
    this.focusedDocumentSymbol = undefined;
    if (!previous) {
      return;
    }
    const presentation = this.documentSymbolPresentation.get(previous);
    previous.labelHighlights = undefined;
    if (presentation) {
      previous.description = presentation.description;
      previous.icon = new vscode.ThemeIcon(presentation.iconId);
    }
    if (refresh) {
      this.symbols.refresh(previous);
    }
  }

  private async enrichCallOccurrenceNode(node: TreeNode): Promise<void> {
    if (!node.location) {
      return;
    }
    try {
      const source = await this.sourceLines.line(
        node.location.uri,
        node.location.range.start.line,
        node.location.range,
      );
      const line = source?.trim();
      if (line) {
        const indirect =
          node.previewMode === "callee-call-site" &&
          looksLikeExplicitIndirectCall(
            source!,
            node.location.range.start.character,
          );
        if (indirect) {
          node.description = node.description
            ? `${node.description} · possible indirect call`
            : "possible indirect call";
        }
        node.tooltip = `${node.location.uri.fsPath}:${node.location.range.start.line + 1}\n${line}`;
        if (indirect) {
          node.tooltip +=
            "\nPossible indirect call: explicit function-pointer syntax.";
        }
      }
    } catch {
      // Keep the location-only label when a virtual or missing file cannot load.
    }
  }

  private async enrichSourceNode(node: TreeNode): Promise<void> {
    if (!node.location) {
      return;
    }
    try {
      const source = await this.sourceLines.line(
        node.location.uri,
        node.location.range.start.line,
        node.location.range,
      );
      const line = source?.trim();
      if (line) {
        node.label = `${node.location.range.start.line + 1}  ${line}`;
        node.tooltip = `${node.location.uri.fsPath}:${node.location.range.start.line + 1}\n${line}`;
      }
    } catch {
      // Keep the location-only label when a virtual or missing file cannot load.
    }
  }

}

interface CallOccurrenceSnapshot {
  label: string;
  uri: string;
  line: number;
  character: number;
  depth: number;
  canonical: boolean;
  expandable: boolean;
  previewMode?: PreviewMode;
  memberScope?: MemberCallerOccurrenceScope;
}

interface CallLocationSnapshot {
  label: string;
  uri: string;
  line: number;
  character: number;
}

interface CallOccurrenceGroupState {
  recursion?: "direct" | "indirect";
  duplicate: boolean;
}

type CallChildCandidate =
  | { kind: "occurrence"; occurrence: CallOccurrence<CallNode> }
  | { kind: "additional"; node: TreeNode };

function compareCallChildCandidates(
  left: CallChildCandidate,
  right: CallChildCandidate,
): number {
  const leftLocation = callChildLocation(left);
  const rightLocation = callChildLocation(right);
  const definitionOrder = Number(right.kind === "occurrence" && !!right.occurrence.definition) -
    Number(left.kind === "occurrence" && !!left.occurrence.definition);
  if (definitionOrder) return definitionOrder;
  return (
    leftLocation.uri.localeCompare(rightLocation.uri) ||
    leftLocation.line - rightLocation.line ||
    leftLocation.character - rightLocation.character ||
    (left.kind === "occurrence" ? left.occurrence.semanticKey : left.node.id ?? "")
      .localeCompare(
        right.kind === "occurrence"
          ? right.occurrence.semanticKey
          : right.node.id ?? "",
      )
  );
}

function callChildLocation(candidate: CallChildCandidate): {
  uri: string;
  line: number;
  character: number;
} {
  if (candidate.kind === "occurrence") {
    return {
      uri: candidate.occurrence.uri,
      line: candidate.occurrence.range.start.line,
      character: candidate.occurrence.range.start.character,
    };
  }
  return {
    uri: candidate.node.location?.uri.toString() ?? "",
    line: candidate.node.location?.range.start.line ?? 0,
    character: candidate.node.location?.range.start.character ?? 0,
  };
}

function compareTreeNodeLocations(left: TreeNode, right: TreeNode): number {
  return (
    (left.location?.uri.toString() ?? "").localeCompare(
      right.location?.uri.toString() ?? "",
    ) ||
    (left.location?.range.start.line ?? 0) -
      (right.location?.range.start.line ?? 0) ||
    (left.location?.range.start.character ?? 0) -
      (right.location?.range.start.character ?? 0)
  );
}

function callOccurrenceSnapshots(roots: TreeNode[]): CallOccurrenceSnapshot[] {
  return flattenLoadedCallNodes(roots)
    .filter((node) => (node.callDepth ?? 0) > 0 && node.location)
    .map((node) => ({
      label: node.label,
      uri: node.location!.uri.toString(),
      line: node.location!.range.start.line,
      character: node.location!.range.start.character,
      depth: node.callDepth ?? 0,
      canonical: node.callPath !== undefined,
      expandable: node.loadChildren !== undefined || node.children !== undefined,
      previewMode: node.previewMode,
      memberScope: node.callOccurrenceScope,
    }));
}

function callerDeclarationSnapshots(roots: TreeNode[]): CallLocationSnapshot[] {
  return flattenLoadedCallNavigationNodes(roots)
    .filter(
      (node) =>
        node.callSupplement === "call-declaration" && node.location,
    )
    .map((node) => ({
      label: node.label,
      uri: node.location!.uri.toString(),
      line: node.location!.range.start.line,
      character: node.location!.range.start.character,
    }));
}

function memberCallerScopeHeadings(roots: TreeNode[]): string[] {
  const labels: string[] = [];
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.callSupplement === "member-scope-heading") {
        labels.push(node.label);
      }
      if (node.children) {
        visit(node.children);
      }
    }
  };
  visit(roots);
  return labels;
}

function callRootSnapshots(roots: TreeNode[]): CallLocationSnapshot[] {
  return roots
    .filter(
      (node) => node.callNode && node.callDepth === 0 && node.location,
    )
    .map((node) => ({
      label: node.label,
      uri: node.location!.uri.toString(),
      line: node.location!.range.start.line,
      character: node.location!.range.start.character,
    }));
}

function hasPathOrDescendant(paths: Set<string>, candidate: string): boolean {
  const prefix = `${candidate}\u0000`;
  for (const path of paths) {
    if (path === candidate || path.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function documentSymbolId(
  location: LocationResult,
  kind: number,
  name: string,
  order: number,
): string {
  const start = location.range.start;
  return [
    "document-symbol",
    location.uri.toString(),
    start.line,
    start.character,
    kind,
    name,
    order,
  ].join(":");
}

function limitNode(label: string): TreeNode {
  logger.compact("CallHierarchy", "nodes", "Node limit reached");
  return viewStatusNode(label, "limited", {
    tooltip:
      "Adjust cInsight.callHierarchy.maximumDepth or maximumNodes if needed.",
  });
}

function flattenLoadedCallNodes(roots: TreeNode[]): TreeNode[] {
  const output: TreeNode[] = [];
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.callKey && node.callSupplement !== "local-definition") {
        output.push(node);
      }
      if (node.children) {
        visit(node.children);
      }
    }
  };
  visit(roots);
  return output;
}

function flattenLoadedCallNavigationNodes(roots: TreeNode[]): TreeNode[] {
  const output: TreeNode[] = [];
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (
        node.callKey ||
        node.callSupplement === "call-declaration" ||
        node.callSupplement === "macro-use"
      ) {
        output.push(node);
      }
      if (node.children) {
        visit(node.children);
      }
    }
  };
  visit(roots);
  return output;
}

function maximumLoadedDepth(roots: TreeNode[]): number {
  return flattenLoadedCallNodes(roots).reduce(
    (maximum, node) => Math.max(maximum, node.callDepth ?? 0),
    0,
  );
}

function callExportNode(node: TreeNode): HierarchyExportNode {
  const occurrenceScope = node.callOccurrenceScope;
  const definition = node.children?.find(child => child.callSupplement === "local-definition");
  const firstUse = definition && node.children?.find(child => child !== definition && child.callKey === definition.callKey);
  return {
    name: node.label,
    description: node.description,
    uri: node.location?.uri.toString(),
    line: node.location ? node.location.range.start.line + 1 : undefined,
    states: [
      ...hierarchyNodeStates(node.label, node.description),
      ...(occurrenceScope ? [occurrenceScope] : []),
    ],
    relationship: node.callRelationship ?? (occurrenceScope
      ? occurrenceScope === "same-variable"
        ? "selected-variable-access"
        : occurrenceScope === "other-variable"
          ? "other-variable-access"
          : "unresolved-variable-access"
      : undefined),
    evidence: node.callRelationship === "macro-use"
      ? {
          source: "macro-references",
          method: "semantic-references",
          confidence: "exact",
        }
      : occurrenceScope
      ? {
          source: "member-caller-scope",
          method: occurrenceScope === "same-variable"
            ? "semantic-variable-references"
            : occurrenceScope === "other-variable"
              ? "different-variable-or-member-path"
              : "unresolved-base-expression",
          confidence: occurrenceScope === "unresolved-variable"
            ? "possible"
            : "exact",
        }
      : undefined,
    children: node.children
      ?.filter(
        (child) =>
          child.callSupplement !== "call-declaration" &&
          child.callSupplement !== "local-definition" &&
          child.callSupplement !== "member-scope-heading",
      )
      .map(child => callExportNode(child === firstUse ? { ...child, children: definition?.children } : child)) ?? [],
  };
}
