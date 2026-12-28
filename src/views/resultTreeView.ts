import { logger } from "../diagnostics/logger";
import { reportViewActionError } from "../utils/viewActionError";
import { createHash, randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { COMMANDS, INTERNAL_COMMANDS, VIEWS, ViewId } from "../ids";
import { readConfiguration } from "../configuration/configuration";
import { MutableTreeProvider, TreeNode } from "./treeNode";
import { ResultTreeDescription, ResultTreeModel } from "./resultTreeModel";
import { parseResultTreeMessage, renderResultTreeWebview } from "./resultTreeWebview";

export interface ResultTreeView extends vscode.Disposable {
  readonly visible: boolean;
  readonly onDidChangeVisibility: vscode.Event<{ visible: boolean }>;
  readonly onDidExpandElement: vscode.Event<{ element: TreeNode; loadedOnly?: boolean }>;
  readonly onDidCollapseElement: vscode.Event<{ element: TreeNode }>;
  reveal(node: TreeNode, options?: {
    expand?: boolean | number; focus?: boolean; select?: boolean;
  }): Promise<void>;
  collapseAll(): Promise<void>;
  setExpanding?(active: boolean): void;
  focus?(): Promise<void>;
}

interface ResultTreeAction { command: string; label: string }

export interface ResultTreeOptions {
  /** Shared by the independent view and all its combined panes, unlike scroll or expansion. */
  callLayout?: { horizontal: boolean };
  persistentFilter?: boolean;
  selectFirstMatchOnFilter?: boolean;
  filterTitle?: string;
  clearTitle?: string;
  noMatchesTitle?: string;
  filterLoadedChildren?: boolean;
  sharedFilter?: { readonly searchText: string; setSearchText(value: string): void | Promise<void> };
  hideCollapseAll?: boolean;
  trackInteraction?: boolean;
  hideBookmarkAction?: boolean;
  onActivate?: (node: TreeNode, intent: "preview" | "open", inputRevision?: number, contextAction?: boolean, presentation?: WebviewResultTree) => Promise<void>;
}

export class WebviewResultTree implements ResultTreeView, vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private filtered = false;
  private readonly flags: Record<string, boolean> = {};
  private readonly flagEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeToolbar = this.flagEmitter.event;

  toolbarFlags(): Readonly<Record<string, boolean>> {
    return {
      [this.id + "Expanding"]: false,
      [this.id + "Expanded"]: false,
      [this.id + "HasBranches"]: false,
      ...this.flags,
    };
  }

  private setFlag(suffix: string, value: boolean): void {
    const key = this.id + suffix;
    if (!!this.flags[key] === value) return;
    this.flags[key] = value;
    if (!this.embedded) void vscode.commands.executeCommand("setContext", key, value);
    this.flagEmitter.fire();
  }

  setExpanding(active: boolean): void {
    for (const tree of this.allPresentations()) tree.setFlag("Expanding", active);
  }

  async setBranches(expand: boolean): Promise<void> {
    if (this.filtered) {
      await this.view?.webview.postMessage({type:"filterExpansion",expand});
    } else if (expand) await this.model.expandLoaded();
    else await this.model.collapseAll();
  }

  private ready = false;
  private disposed = false;
  private dirty = true;
  private refreshTimer?: NodeJS.Timeout;
  private pendingReveal?: { type: "reveal"; id: string; focus: boolean; select: boolean };
  private readonly disposables: vscode.Disposable[] = [];
  private readonly viewListeners: vscode.Disposable[] = [];
  private readonly visibilityEmitter = new vscode.EventEmitter<{ visible: boolean }>();
  private readonly expandEmitter = new vscode.EventEmitter<{ element: TreeNode; loadedOnly?: boolean }>();
  private readonly collapseEmitter = new vscode.EventEmitter<{ element: TreeNode }>();
  private readonly resolutionTokens = new WeakMap<TreeNode, number>();
  private nextResolutionToken = 1;
  private status = "";
  private focused = false;
  private revision = 0;
  private automaticFollowBlocked = true;
  private readonly interactionEmitter = new vscode.EventEmitter<{ focused: boolean; inputRevision: number }>();
  private readonly viewportEmitter = new vscode.EventEmitter<{ node: TreeNode; inputRevision: number }>();
  private readonly presentations = new Set<WebviewResultTree>();
  private readonly presentationEmitter = new vscode.EventEmitter<WebviewResultTree>();
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;
  readonly onDidCreatePresentation = this.presentationEmitter.event;
  private preferredPresentation?: WebviewResultTree;
  private readonly effectiveVisibilityEmitter = new vscode.EventEmitter<{ visible: boolean }>();
  private lastEffectiveVisible = false;
  private emitEffectiveVisibility(): void {
    const visible = this.effectiveVisible;
    if (visible !== this.lastEffectiveVisible) { this.lastEffectiveVisible = visible; this.effectiveVisibilityEmitter.fire({visible}); }
  }
  readonly onDidChangeEffectiveVisibility = this.effectiveVisibilityEmitter.event;
  get effectiveVisible(): boolean { return this.visible || [...this.presentations].some(view => view.visible); }
  readonly onDidChangeInteraction = this.interactionEmitter.event;
  readonly onDidLoseFollowVisibility = this.viewportEmitter.event;
  get hasFocus(): boolean { return this.focused; }
  get inputRevision(): number { return this.revision; }
  readonly onDidChangeVisibility = this.visibilityEmitter.event;
  readonly onDidExpandElement = this.expandEmitter.event;
  readonly onDidCollapseElement = this.collapseEmitter.event;
  readonly model: ResultTreeModel<TreeNode>;

  constructor(
    private readonly id: ViewId,
    private readonly provider: MutableTreeProvider,
    private readonly extensionUri: vscode.Uri,
    private readonly options: ResultTreeOptions = {},
    private readonly embedded = false,
  ) {
    this.model = new ResultTreeModel({
      roots: () => provider.getRoots(),
      describe: (node) => this.describe(node),
      children: (node) => provider.getChildren(node),
      prepareExpansion: node => provider.prepareExpansion(node),
      parent: (node) => provider.getParent(node),
      loadedChildren: options.filterLoadedChildren || options.sharedFilter ? node => node.children ?? [] : undefined,
    });
    if (!options.persistentFilter) this.model.setFilterEnabled(false);
    this.disposables.push(
      this.model.onChange(() => this.publish()),
      this.model.onExpansion((node, expanded, loadedOnly) => {
        if (expanded) this.expandEmitter.fire({ element: node, loadedOnly });
        else this.collapseEmitter.fire({ element: node });
      }),
      provider.onDidChangeTreeData(node => {
        if (node && options.persistentFilter && options.filterLoadedChildren && this.model.filterSnapshot()) this.refreshPresentations([node]);
        else this.scheduleRefresh();
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("cInsight.navigation.doubleClickInterval")) this.publish();
      }),
    );
  }

  get visible(): boolean { return this.view?.visible ?? false; }

  createPresentation(view: vscode.WebviewView): WebviewResultTree {
    const presentation = new WebviewResultTree(this.id, this.provider, this.extensionUri, this.options, true);
    presentation.setExpanding(!!this.flags[this.id + "Expanding"]);
    this.presentations.add(presentation);
    presentation.setStatus(this.status);
    const listeners = [
      presentation.onDidChangeVisibility(() => this.emitEffectiveVisibility()),
      presentation.onDidChangeInteraction(({ focused }) => { if (focused) this.preferredPresentation = presentation; }),
      presentation.onDidExpandElement(event => this.expandEmitter.fire(event)),
      presentation.onDidCollapseElement(event => this.collapseEmitter.fire(event)),
    ];
    this.presentationEmitter.fire(presentation);
    presentation.resolveWebviewView(view);
    view.onDidDispose(() => {
      this.presentations.delete(presentation);
      if (this.preferredPresentation === presentation) this.preferredPresentation = undefined;
      presentation.dispose();
      listeners.forEach(listener => listener.dispose());
      this.emitEffectiveVisibility();
    });
    this.emitEffectiveVisibility();
    return presentation;
  }

  get activePresentation(): WebviewResultTree {
    return this.preferredPresentation?.visible ? this.preferredPresentation
      : this.visible ? this : [...this.presentations].find(view => view.visible) ?? this;
  }

  allPresentations(): readonly WebviewResultTree[] { return [this, ...this.presentations]; }

  toggleCallLayout(): boolean {
    const layout = this.options.callLayout;
    if (!layout) throw new Error("Not a call hierarchy view");
    layout.horizontal = !layout.horizontal;
    for (const pane of this.allPresentations()) {
      if (pane.ready && pane.visible) {
        void pane.view?.webview.postMessage({ type: "callLayout", horizontal: layout.horizontal });
      }
    }
    return layout.horizontal;
  }

  prefer(presentation: WebviewResultTree): void {
    if (presentation === this || this.presentations.has(presentation)) this.preferredPresentation = presentation;
  }

  show(preserveFocus = true): void { this.activePresentation.view?.show(preserveFocus); }

  async focus(): Promise<void> {
    const presentation = this.activePresentation;
    if (presentation !== this && presentation.view?.visible) presentation.view.show(false);
    else await vscode.commands.executeCommand(`${this.id}.focus`);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.viewListeners.splice(0).forEach((item) => item.dispose());
    this.view = view;
    this.ready = false;
    const assets = vscode.Uri.joinPath(this.extensionUri, "dist", "codicons");
    view.webview.options = { enableScripts: true, localResourceRoots: [assets] };
    view.webview.html = renderResultTreeWebview({
      nonce: randomBytes(16).toString("hex"),
      cspSource: view.webview.cspSource,
      iconsUri: view.webview.asWebviewUri(vscode.Uri.joinPath(assets, "codicon.css")).toString(),
      label: view.title ?? this.id,
      collapseTitle: vscode.l10n.t("Collapse All"),
      filterTitle: this.options.filterTitle ?? vscode.l10n.t("Filter loaded results"),
      persistentFilter: this.options.persistentFilter,
      selectFirstMatchOnFilter: this.options.selectFirstMatchOnFilter,
      hideCollapseAll: this.options.hideCollapseAll,
      trackInteraction: this.options.trackInteraction,
      callTree: !!this.options.callLayout,
      diagnosticActions: this.id === VIEWS.STATUS,
      treeControls: !!(this.options.filterLoadedChildren || this.options.sharedFilter),
      clearTitle: this.options.clearTitle ?? vscode.l10n.t("Clear filter"),
      noMatchesTitle: this.options.noMatchesTitle ?? vscode.l10n.t("No matching results"),
      expandTitle: vscode.l10n.t("Expand"),
      collapseNodeTitle: vscode.l10n.t("Collapse"),
    });
    this.viewListeners.push(
      view.webview.onDidReceiveMessage((message: unknown) => {
        void this.handleMessage(message).catch((error: unknown) => reportViewActionError(this.id, error));
      }),
      view.onDidChangeVisibility(() => {
        if (!view.visible) this.focused = false;
        this.visibilityEmitter.fire({ visible: view.visible });
        this.emitEffectiveVisibility();
        if (view.visible) this.scheduleRefresh();
      }),
      view.onDidDispose(() => {
        if (this.view === view) { this.view = undefined; this.ready = false; this.focused = false; }
        this.visibilityEmitter.fire({ visible: false });
        this.emitEffectiveVisibility();
      }),
    );
    this.visibilityEmitter.fire({ visible: view.visible });
    this.emitEffectiveVisibility();
  }

  async reveal(node: TreeNode, options: {
    expand?: boolean | number; focus?: boolean; select?: boolean;
  } = {}): Promise<void> {
    if (this.activePresentation !== this) return this.activePresentation.reveal(node, options);
    if (options.focus || options.select !== false) {
      if (!this.view) await vscode.commands.executeCommand(`${this.id}.focus`);
      this.view?.show(!options.focus);
    }
    const existing = this.options.persistentFilter && !options.expand
      ? this.model.snapshot().find(row => row.node === node)?.id : undefined;
    const id = existing ?? await this.model.reveal(node,
      options.expand === true ? 1 : typeof options.expand === "number" ? options.expand : 0);
    if (id) {
      this.pendingReveal = {
        type: "reveal", id, focus: !!options.focus, select: options.select !== false,
      };
      this.publishReveal();
    }
  }

  async collapseAll(): Promise<void> { await this.activePresentation.model.collapseAll(); }

  setStatus(status: string): void {
    this.status = status;
    this.presentations.forEach(view => view.setStatus(status));
    if (this.ready && this.visible) void this.view?.webview.postMessage({ type: "status", status });
  }

  setAutomaticFollowBlocked(blocked: boolean): void {
    this.automaticFollowBlocked = blocked;
    if (this.ready && this.visible) void this.view?.webview.postMessage({ type: "autoFollowPolicy", blocked });
  }

  async followTarget(node: TreeNode, action: { clear: "always" | "ifHidden" | "never"; reveal: boolean; inputRevision: number }, current: () => boolean): Promise<boolean> {
    if (!current() || !this.ready || !this.visible || this.automaticFollowBlocked) return false;
    const id = this.model.snapshot().find(row => row.node === node)?.id ?? (action.reveal && action.clear !== "never"
      ? await this.model.reveal(node) : this.model.filterSnapshot()?.find(row => row.node === node)?.id);
    if (!id || !current() || this.automaticFollowBlocked || !this.ready || !this.visible) return false;
    return !!await this.view?.webview.postMessage({ type: "autoFollow", id, ...action });
  }

  refreshPresentations(nodes: TreeNode[]): void {
    this.presentations.forEach(view => view.refreshPresentations(nodes));
    const rows = nodes.map(node => this.model.updateDescription(node));
    if (rows.some(row => !row)) { this.scheduleRefresh(); return; }
    if (!this.ready || !this.visible) return;
    void this.view?.webview.postMessage({ type: "patch", rows: rows.map(row => {
      const { node, ...value } = row!;
      return { ...value, actions: this.actions(node) };
    }) });
  }

  async interactionForTest(message?: unknown): Promise<unknown> {
    if (message && message !== "filterSnapshot") await this.handleMessage(message);
    else await this.model.refresh();
    return (message === "filterSnapshot" ? this.model.filterSnapshot() ?? [] : this.model.snapshot()).map((row) => ({
      id: row.id, label: row.label, parent: row.parent,
      description: row.description,
      expanded: row.expanded, expandable: row.expandable,
      uri: row.node.location?.uri.toString(), line: row.node.location?.range.start.line,
    }));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeEmitter.fire(); this.disposeEmitter.dispose();
    clearTimeout(this.refreshTimer);
    this.viewListeners.splice(0).forEach((item) => item.dispose());
    this.disposables.splice(0).forEach((item) => item.dispose());
    this.model.dispose();
    this.visibilityEmitter.dispose(); this.expandEmitter.dispose(); this.collapseEmitter.dispose();
    this.interactionEmitter.dispose(); this.viewportEmitter.dispose();
    this.presentations.forEach(view => view.dispose()); this.presentations.clear();
    this.effectiveVisibilityEmitter.dispose();
    this.flagEmitter.dispose();
    this.presentationEmitter.dispose();
  }

  private scheduleRefresh(): void {
    this.dirty = true;
    if (this.disposed || !this.visible || !this.ready || this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh().catch((error: unknown) => logger.error("Tree", "Result tree refresh failed", error));
    }, 0);
  }

  private async refresh(): Promise<void> {
    if (this.disposed || !this.dirty) return;
    this.dirty = false;
    await this.model.refresh();
  }

  private describe(node: TreeNode): ResultTreeDescription {
    const label = node.label.replace(/\r?\n/g, " ");
    const callLocation = this.options.callLayout && node.location;
    const state = node.collapsibleState ?? (node.children || node.loadChildren
      ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    let resolutionToken = this.resolutionTokens.get(node);
    if (node.resolveVisible && !resolutionToken) {
      resolutionToken = this.nextResolutionToken++;
      this.resolutionTokens.set(node, resolutionToken);
    }
    const rawKey = node.id ?? [node.contextValue, label, node.location?.uri.toString(),
      node.location?.range.start.line, node.location?.range.start.character,
      node.location?.range.end.line, node.location?.range.end.character].join(":");
    return {
      key: createHash("sha256").update(rawKey).digest("hex").slice(0, 24),
      label,
      description: node.description?.replace(/\r?\n/g, " "),
      filterText: node.filterText,
      tooltip: typeof node.tooltip === "string" ? node.tooltip : node.tooltip?.value,
      callLine: callLocation ? callLocation.range.start.line + 1 : undefined,
      callHint: callLocation ? [node.callNode?.raw.detail,
        `${callLocation.uri.fsPath}:${callLocation.range.start.line + 1}`]
        .filter(Boolean).join("\n") : undefined,
      icon: node.icon?.id, iconColor: node.icon?.color?.id,
      highlights: node.labelHighlights,
      expandable: state !== vscode.TreeItemCollapsibleState.None,
      initiallyExpanded: state === vscode.TreeItemCollapsibleState.Expanded,
      navigable: !!node.location,
      actionable: !!node.command,
      resolutionToken: node.resolveVisible ? resolutionToken : undefined,
    };
  }

  private async handleMessage(value: unknown): Promise<void> {
    if (this.disposed) return;
    const message = parseResultTreeMessage(value);
    if (!message) return;
    if (message.type === "ready") {
      this.ready = true;
      this.revision = 0;
      this.dirty = true;
      if (this.visible) await this.refresh();
      this.setAutomaticFollowBlocked(this.automaticFollowBlocked);
      return;
    }
    if (message.type === "treeState") {
      this.filtered = message.filtered;
      this.setFlag("Expanded", message.expanded);
      this.setFlag("HasBranches", message.branches);
      return;
    }
    if (message.type === "filterVisibility") {
      if (!this.options.persistentFilter && this.options.filterLoadedChildren) this.model.setFilterEnabled(message.visible);
      return;
    }
    if (message.type === "filter") {
      await this.options.sharedFilter?.setSearchText(message.query);
      return;
    }
    if (message.type === "interaction") {
      if (this.options.trackInteraction) {
        this.focused = message.focused;
        if (message.focused) this.preferredPresentation = this;
        this.revision = message.inputRevision;
        this.interactionEmitter.fire(message);
      }
      return;
    }
    if (message.type === "focus") { this.preferredPresentation = this; this.interactionEmitter.fire({ focused: true, inputRevision: this.revision }); return; }
    if (message.type === "collapseAll") { await this.collapseAll(); return; }
    if (message.type === "resolve") {
      for (const id of message.ids) {
        const node = this.model.row(id)?.node;
        if (node?.resolveVisible) this.provider.getTreeItem(node);
      }
      return;
    }
    if (!("id" in message)) return;
    const row = this.model.row(message.id);
    if (!row) return;
    if (message.type === "viewportClipped") {
      if (this.options.trackInteraction && this.visible && !this.focused && !this.automaticFollowBlocked && message.inputRevision === this.revision)
        this.viewportEmitter.fire({node:row.node,inputRevision:message.inputRevision});
    } else if (message.type === "expand") {
      await this.model.setExpanded(row.id, message.expanded);
    } else if (message.type === "activate") {
      if (this.options.onActivate && row.node.location) {
        await this.options.onActivate(row.node, message.intent, message.inputRevision ?? this.revision, false, this);
      } else if (row.node.command) {
        const command = row.node.command;
        await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
      } else if (row.node.location) {
        await vscode.commands.executeCommand(
          INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION, row.node, this.id, message.intent,
        );
      }
    } else if (message.type === "action" &&
      this.actions(row.node).some((action) => action.command === message.command)) {
      if (this.options.onActivate && message.command === COMMANDS.OPEN_LOCATION) {
        await this.options.onActivate(row.node, "open", message.inputRevision ?? this.revision, true, this);
      } else {
        await vscode.commands.executeCommand(message.command, row.node);
      }
    }
  }

  private publish(): void {
    if (!this.ready || !this.visible || this.disposed) return;
    void this.view?.webview.postMessage({
      type: "state", doubleClickInterval: readConfiguration().navigationDoubleClickInterval,
      horizontal: this.options.callLayout?.horizontal,
      status: this.status, sharedQuery: this.options.sharedFilter?.searchText,
      rows: this.model.snapshot().map(({ node, ...row }) => ({
        ...row, loadedBranch: node.children?.length ? true : undefined, actions: this.actions(node),
      })),
      filterRows: this.model.filterSnapshot()?.map(({ node, ...row }) => ({
        ...row, actions: this.actions(node),
      })),
    });
    this.publishReveal();
  }

  private publishReveal(): void {
    if (this.ready && this.visible && this.pendingReveal && this.model.row(this.pendingReveal.id)) {
      void this.view?.webview.postMessage(this.pendingReveal);
      this.pendingReveal = undefined;
    }
  }

  private actions(node: TreeNode): ResultTreeAction[] {
    const actions: ResultTreeAction[] = [];
    if (node.location) {
      actions.push({ command: COMMANDS.OPEN_LOCATION, label: vscode.l10n.t("Open Location") });
      if (node.contextValue !== "bookmarkLocation" && !this.options.hideBookmarkAction) {
        actions.push({ command: COMMANDS.BOOKMARKS_ADD, label: vscode.l10n.t("Add Bookmark") });
      }
    }
    if (node.contextValue === "macroCallerRoot") {
      actions.push({ command: COMMANDS.CALLERS_SHOW_EXPANDED_TARGET, label: vscode.l10n.t("Query Expanded Function Callers") });
    }
    if (node.contextValue === "referenceLocation") {
      actions.push({ command: COMMANDS.REFERENCES_COPY, label: vscode.l10n.t("Copy Reference") });
    }
    if (node.contextValue === "bookmarkLocation") {
      actions.push(
        { command: COMMANDS.BOOKMARKS_RENAME, label: vscode.l10n.t("Rename Bookmark") },
        { command: COMMANDS.BOOKMARKS_CHANGE_GROUP, label: vscode.l10n.t("Change Bookmark Group") },
        { command: COMMANDS.BOOKMARKS_DELETE, label: vscode.l10n.t("Delete Bookmark") },
      );
    }
    if (node.contextValue === "bookmarkGroup") {
      actions.push(
        { command: COMMANDS.BOOKMARKS_RENAME_GROUP, label: vscode.l10n.t("Rename Bookmark Group") },
        { command: COMMANDS.BOOKMARKS_EXPORT, label: vscode.l10n.t("Export Bookmarks") },
        { command: COMMANDS.BOOKMARKS_DELETE_GROUP, label: vscode.l10n.t("Delete Bookmark Group") },
      );
    }
    return actions;
  }
}
