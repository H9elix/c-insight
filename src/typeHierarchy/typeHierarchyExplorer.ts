import * as vscode from "vscode";
import { SymbolKind, TypeHierarchyItem } from "vscode-languageclient/node";
import { AnalysisService } from "../analysis/analysisService";
import { COMMANDS } from "../ids";
import {
  TypeHierarchyDirection,
  TypeHierarchyRepository,
} from "./typeHierarchyRepository";
import {
  hierarchyExpansionMessage,
  hierarchyExpansionStopReason,
} from "../utils/hierarchyExpansion";
import { HierarchyTreeState } from "../utils/hierarchyTreeState";
import {
  isTypeHierarchyRecursion,
  matchesTypeHierarchySearchFilters,
  TypeHierarchyRelation,
  typeHierarchyEvidence,
  typeHierarchyKey,
} from "../utils/typeHierarchy";
import {
  HierarchyExportNode,
  hierarchyNodeStates,
  renderHierarchyExport,
} from "../utils/hierarchyExport";
import {
  MutableTreeProvider,
  TreeNode,
  viewStatusNode,
} from "../views/treeNode";
import { writeExportWithinBudget } from "../utils/exportWriter";
import type { ResultTreeView } from "../views/resultTreeView";

export type { TypeHierarchyDirection } from "./typeHierarchyRepository";

export class TypeHierarchyExplorer implements vscode.Disposable {
  readonly supertypes = new MutableTreeProvider();
  readonly subtypes = new MutableTreeProvider();
  private readonly views = new Map<
    TypeHierarchyDirection,
    ResultTreeView
  >();
  private readonly treeState = {
    supertypes: new HierarchyTreeState(),
    subtypes: new HierarchyTreeState(),
  };
  private cancellation?: vscode.CancellationTokenSource;
  private rootName?: string;
  private stale = false;

  constructor(
    private readonly analysis: AnalysisService,
    private readonly repository: TypeHierarchyRepository,
  ) {
    this.publishEmpty();
  }

  attachTreeView(
    direction: TypeHierarchyDirection,
    view: ResultTreeView,
  ): void {
    this.views.set(direction, view);
  }

  async show(
    direction: TypeHierarchyDirection,
    uri: vscode.Uri,
    position: vscode.Position,
  ): Promise<void> {
    this.stopExpansion();
    if (this.requiresEngineChange) {
      if (this.analysis.awaitingEngine) this.analysis.suggestSetup();
      await this.views.get(direction)?.focus?.();
      return;
    }
    this.provider(direction).setRoots([
      viewStatusNode(vscode.l10n.t("Querying type hierarchy…"), "loading"),
    ]);
    try {
      const roots = await this.repository.prepare(uri, position);
      if (roots.length === 0) {
        this.provider(direction).setRoots([
          viewStatusNode(
            vscode.l10n.t("No type hierarchy is available at the cursor"),
            "empty",
          ),
        ]);
        return;
      }
      this.setRoots(roots);
      const view = this.views.get(direction);
      if (view?.focus) await view.focus();
      else await vscode.commands.executeCommand(
        direction === "supertypes"
          ? "cInsight.supertypes.focus"
          : "cInsight.subtypes.focus",
      );
    } catch (error) {
      this.provider(direction).setRoots([
        viewStatusNode(vscode.l10n.t("Type hierarchy query failed"), "error", {
          description: String(error),
          tooltip: String(error),
        }),
      ]);
    }
  }

  async search(direction: TypeHierarchyDirection): Promise<void> {
    const nodes = flatten(this.provider(direction).getRoots()).filter(
      (node) => node.location && node.typeHierarchyEvidence && node.typeKind,
    );
    if (nodes.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: No loaded type hierarchy nodes to search."),
      );
      return;
    }
    const kinds = [
      "all",
      ...new Set(nodes.map((node) => node.typeKind).filter(Boolean)),
    ] as string[];
    const kind = await vscode.window.showQuickPick(
      kinds.map((value) => ({
        label: value === "all" ? vscode.l10n.t("All type kinds") : value,
        value,
      })),
      {
        title: vscode.l10n.t("Filter Loaded {direction} by Type Kind", { direction: localizedLabel(direction) }),
      },
    );
    if (!kind) {
      return;
    }
    const relationships: Array<TypeHierarchyRelation | "all"> = [
      "all",
      "queried-type",
      direction === "supertypes" ? "direct-supertype" : "direct-subtype",
    ];
    const relationship = await vscode.window.showQuickPick(
      relationships.map((value) => ({
        label: value === "all" ? vscode.l10n.t("All relationships") : value,
        value,
      })),
      {
        title: vscode.l10n.t("Filter Loaded {direction} by Relationship", { direction: localizedLabel(direction) }),
      },
    );
    if (!relationship) {
      return;
    }
    const filtered = nodes.filter((node) =>
      matchesTypeHierarchySearchFilters(
        {
          kind: node.typeKind!,
          relationship: node.typeHierarchyEvidence!.relationship,
        },
        kind.value,
        relationship.value,
      ),
    );
    if (filtered.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: No loaded type hierarchy nodes match the selected filters."),
      );
      return;
    }
    const selected = await vscode.window.showQuickPick(
      filtered.map((node) => ({
        label: node.label,
        description:
          `${node.typeKind} · ${node.typeHierarchyEvidence?.relationship} · depth ${node.typeDepth ?? 0}`,
        detail: node.location
          ? `${vscode.workspace.asRelativePath(node.location.uri)}:${node.location.range.start.line + 1} · ${(node.typePath ?? [node.label]).join(" → ")}`
          : undefined,
        node,
      })),
      {
        title: vscode.l10n.t("Search Loaded {direction}", { direction: localizedLabel(direction) }),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (selected) {
      await this.views.get(direction)?.reveal(selected.node, {
        focus: true,
        select: true,
        expand: true,
      });
    }
  }

  async promptExpand(direction: TypeHierarchyDirection): Promise<void> {
    const maximum = this.maximumDepth;
    const value = await vscode.window.showInputBox({
      title: vscode.l10n.t("Expand {direction} to Depth", { direction: localizedLabel(direction) }),
      value: String(Math.max(1, this.defaultDepth)),
      validateInput: (input) => {
        const depth = Number(input);
        return Number.isInteger(depth) && depth >= 1 && depth <= maximum
          ? undefined
          : vscode.l10n.t("Enter an integer from 1 to {maximum}", { maximum });
      },
    });
    if (value !== undefined) {
      await this.expand(direction, Number(value), true);
    }
  }

  stopExpansion(): void {
    if (this.cancellation) this.views.forEach(view => view.setExpanding?.(false));
    this.cancellation?.cancel();
    this.cancellation?.dispose();
    this.cancellation = undefined;
  }

  async export(
    direction: TypeHierarchyDirection,
    format: "text" | "json" | "mermaid",
  ): Promise<void> {
    const roots = this.dataRoots(direction);
    if (roots.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("C Insight: No loaded {direction} to export.", { direction: localizedLabel(direction).toLowerCase() }),
      );
      return;
    }
    const target = await vscode.window.showSaveDialog({
      title: vscode.l10n.t("Export {direction} as {format}", { direction: localizedLabel(direction), format: format.toUpperCase() }),
      filters:
        format === "json"
          ? { JSON: ["json"] }
          : format === "mermaid"
            ? { Mermaid: ["mmd"], Markdown: ["md"] }
            : { Text: ["txt"] },
    });
    if (!target) {
      return;
    }
    const content = renderHierarchyExport(
      roots.map(typeExportNode),
      {
        relation: "type",
        direction,
        edgeDirection:
          direction === "supertypes" ? "child-to-parent" : "parent-to-child",
        summary: this.exportSummary(direction, roots),
      },
      format,
    );
    await writeExportWithinBudget(
      target,
      format === "mermaid" && target.path.toLowerCase().endsWith(".md")
        ? `\`\`\`mermaid\n${content}\n\`\`\`\n`
        : content,
    );
  }

  invalidate(): void {
    this.stopExpansion();
    this.repository.invalidate();
    this.treeState.supertypes.clearSeen();
    this.treeState.subtypes.clearSeen();
    if (this.rootName) {
      this.markStale();
    }
  }

  sourceChanged(): void {
    this.stopExpansion();
    this.repository.markDirty();
    if (this.rootName) {
      this.markStale();
    }
  }

  dispose(): void {
    this.stopExpansion();
    this.supertypes.dispose();
    this.subtypes.dispose();
  }

  private setRoots(items: TypeHierarchyItem[]): void {
    this.repository.invalidate();
    this.stale = false;
    this.rootName = items[0]?.name;
    for (const direction of ["supertypes", "subtypes"] as const) {
      this.treeState[direction].reset();
      this.provider(direction).setRoots(
        items.map((item) => this.node(item, direction, [], 0)),
      );
    }
    if (this.defaultDepth > 0) {
      void this.expand("supertypes", this.defaultDepth).then(() =>
        this.expand("subtypes", this.defaultDepth),
      );
    }
  }

  private node(
    item: TypeHierarchyItem,
    direction: TypeHierarchyDirection,
    ancestors: string[],
    depth: number,
    ancestorNames: string[] = [],
  ): TreeNode {
    const key = typeHierarchyKey(item);
    const recursive = isTypeHierarchyRecursion(item, ancestors);
    const { duplicate } = this.treeState[direction].record(key, recursive);
    const uri = vscode.Uri.parse(item.uri);
    const range = this.analysis.toVsRange(item.selectionRange);
    const atDepthLimit = depth >= this.maximumDepth;
    const kind = typeKindLabel(item.kind);
    const evidence = typeHierarchyEvidence(direction, depth);
    const locationDetail =
      item.detail ??
      `${vscode.workspace.asRelativePath(uri)}:${range.start.line + 1}`;
    const state = recursive
      ? "cycle: stable type identity occurs in the active ancestor path"
      : duplicate
        ? "duplicate: stable type identity was already loaded elsewhere"
        : undefined;
    const detail = [kind, state, locationDetail].filter(Boolean).join(" · ");
    const tooltip = [
      `${kind}: ${item.name}`,
      `Relationship: ${evidence.relationship}`,
      `Evidence: ${evidence.source} ${evidence.method}`,
      `Confidence: ${evidence.confidence}`,
      `Declaration: ${uri.fsPath}:${range.start.line + 1}:${range.start.character + 1}`,
      item.detail ? `Detail: ${item.detail}` : undefined,
      state ? `State: ${state}` : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      id: `type:${direction}:${ancestors.join(">")}:${key}`,
      label: item.name,
      description: atDepthLimit ? `${detail} · max depth` : detail,
      tooltip,
      icon: new vscode.ThemeIcon(
        recursive ? "debug-restart" : duplicate ? "copy" : typeIcon(item.kind),
      ),
      location: { uri, range },
      previewMode: "definition",
      previewTitle: item.name,
      contextValue: "typeHierarchyLocation",
      typeHierarchyEvidence: evidence,
      typeKind: kind,
      typeDepth: depth,
      typePath: [...ancestorNames, item.name],
      collapsibleState:
        recursive || duplicate || atDepthLimit
          ? vscode.TreeItemCollapsibleState.None
          : vscode.TreeItemCollapsibleState.Collapsed,
      loadChildren:
        recursive || duplicate || atDepthLimit
          ? undefined
          : async () => {
              if (this.treeState[direction].atLimit(this.maximumNodes)) {
                return [limitNode()];
              }
              const children = await this.children(item, direction);
              if (children.length === 0) {
                return [emptyNode(direction)];
              }
              const loaded = children
                .slice(
                  0,
                  this.treeState[direction].remaining(this.maximumNodes),
                )
                .map((child) =>
                  this.node(
                    child,
                    direction,
                    [...ancestors, key],
                    depth + 1,
                    [...ancestorNames, item.name],
                  ),
                );
              if (loaded.length < children.length) {
                loaded.push(limitNode());
              }
              return loaded;
            },
    };
  }

  private children(
    item: TypeHierarchyItem,
    direction: TypeHierarchyDirection,
  ): Promise<TypeHierarchyItem[]> {
    return this.repository.related(
      item,
      direction,
      this.cancellation?.token,
    );
  }

  private async expand(
    direction: TypeHierarchyDirection,
    depth: number,
    announce = false,
  ): Promise<void> {
    this.stopExpansion();
    const cancellation = new vscode.CancellationTokenSource();
    this.cancellation = cancellation;
    this.views.get(direction)?.setExpanding?.(true);
    try {
      const visit = async (nodes: TreeNode[], current: number): Promise<void> => {
        if (
          current >= depth ||
          cancellation.token.isCancellationRequested ||
          this.treeState[direction].atLimit(this.maximumNodes)
        ) {
          return;
        }
        for (const node of nodes) {
          if (cancellation.token.isCancellationRequested) {
            return;
          }
          if (node.loadChildren && !node.children) {
            node.children = await node.loadChildren();
            for (const child of node.children) {
              child.parent = node;
            }
            node.loadChildren = undefined;
            this.provider(direction).refresh(node);
          }
          if (node.children) {
            await visit(node.children, current + 1);
          }
        }
      };
      await visit(this.dataRoots(direction), 0);
      if (announce) {
        this.publishExpansionStatus(direction, depth, false);
      }
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        throw error;
      }
      if (announce) {
        this.publishExpansionStatus(direction, depth, true);
      }
    } finally {
      if (this.cancellation === cancellation) {
        this.cancellation = undefined;
        this.views.get(direction)?.setExpanding?.(false);
      }
      cancellation.dispose();
    }
  }

  private publishExpansionStatus(
    direction: TypeHierarchyDirection,
    requestedDepth: number,
    cancelled: boolean,
  ): void {
    const reason = hierarchyExpansionStopReason({
      cancelled,
      loadedNodes: this.treeState[direction].loadedNodes,
      maximumNodes: this.maximumNodes,
      requestedDepth,
      maximumDepth: this.maximumDepth,
    });
    if (!reason) {
      return;
    }
    const message = hierarchyExpansionMessage(
      reason,
      this.maximumDepth,
      this.maximumNodes,
    );
    const provider = this.provider(direction);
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

  private markStale(): void {
    if (this.stale) {
      return;
    }
    this.stale = true;
    for (const direction of ["supertypes", "subtypes"] as const) {
      this.provider(direction).setRoots([
        viewStatusNode(
          vscode.l10n.t("Type hierarchy for {name} is stale", { name: this.rootName ?? vscode.l10n.t("type") }),
          "stale",
          {
          description: vscode.l10n.t("run Show Type Hierarchy again"),
          },
        ),
        ...this.provider(direction).getRoots(),
      ]);
    }
  }

  private get requiresEngineChange(): boolean {
    return this.analysis.awaitingEngine || this.analysis.analysisEngine !== "clangd";
  }

  private publishEmpty(): void {
    for (const direction of ["supertypes", "subtypes"] as const) {
      if (this.requiresEngineChange) {
        const label = vscode.l10n.t("Select Analysis Engine…");
        this.provider(direction).setRoots([
          viewStatusNode(vscode.l10n.t("Select clangd to browse type hierarchies."), "idle"),
          viewStatusNode(label, "idle", { command: { command: COMMANDS.SELECT_ENGINE, title: label } }),
        ]);
        continue;
      }
      this.provider(direction).setRoots([
        viewStatusNode(
          vscode.l10n.t("Place the cursor on a C++ type and show {direction}", { direction: localizedLabel(direction) }),
          "idle",
        ),
      ]);
    }
  }

  private provider(direction: TypeHierarchyDirection): MutableTreeProvider {
    return direction === "supertypes" ? this.supertypes : this.subtypes;
  }

  private dataRoots(direction: TypeHierarchyDirection): TreeNode[] {
    return this.provider(direction)
      .getRoots()
      .filter((node) => node.location);
  }

  private exportSummary(
    direction: TypeHierarchyDirection,
    roots: TreeNode[],
  ): Record<string, unknown> {
    const nodes = flatten(roots).filter((node) => node.location);
    const count = (values: Array<string | undefined>): Record<string, number> =>
      values.reduce<Record<string, number>>((output, value) => {
        if (value) {
          output[value] = (output[value] ?? 0) + 1;
        }
        return output;
      }, {});
    const states = nodes.flatMap((node) =>
      hierarchyNodeStates(node.label, node.description),
    );
    return {
      loadedNodes: nodes.length,
      maximumLoadedDepth: nodes.reduce(
        (maximum, node) => Math.max(maximum, node.typeDepth ?? 0),
        0,
      ),
      unexpandedNodes: nodes.filter((node) => Boolean(node.loadChildren)).length,
      kinds: count(nodes.map((node) => node.typeKind)),
      relationships: count(
        nodes.map((node) => node.typeHierarchyEvidence?.relationship),
      ),
      states: count(states),
      truncatedBy: {
        maximumDepth: states.includes("maximum-depth"),
        maximumNodes:
          this.treeState[direction].loadedNodes >= this.maximumNodes ||
          states.includes("maximum-nodes"),
      },
    };
  }

  private get defaultDepth(): number {
    return vscode.workspace
      .getConfiguration("cInsight.typeHierarchy")
      .get<number>("defaultDepth", 0);
  }

  private get maximumDepth(): number {
    return vscode.workspace
      .getConfiguration("cInsight.typeHierarchy")
      .get<number>("maximumDepth", 10);
  }

  private get maximumNodes(): number {
    return vscode.workspace
      .getConfiguration("cInsight.typeHierarchy")
      .get<number>("maximumNodes", 2_000);
  }
}

function flatten(roots: TreeNode[]): TreeNode[] {
  return roots.flatMap((root) => [
    root,
    ...(root.children ? flatten(root.children) : []),
  ]);
}

function localizedLabel(direction: TypeHierarchyDirection): string {
  return direction === "supertypes"
    ? vscode.l10n.t("Supertypes")
    : vscode.l10n.t("Subtypes");
}

function typeKindLabel(kind: number): string {
  if (kind === SymbolKind.Class) {
    return "Class";
  }
  if (kind === SymbolKind.Struct) {
    return "Struct";
  }
  if (kind === SymbolKind.Interface) {
    return "Interface";
  }
  return "Type";
}

function typeIcon(kind: number): string {
  if (kind === SymbolKind.Struct) {
    return "symbol-struct";
  }
  if (kind === SymbolKind.Interface) {
    return "symbol-interface";
  }
  return "symbol-class";
}

function emptyNode(direction: TypeHierarchyDirection): TreeNode {
  return viewStatusNode(
    direction === "supertypes" ? "No supertypes" : "No subtypes",
    "empty",
  );
}

function limitNode(): TreeNode {
  return viewStatusNode(vscode.l10n.t("Type hierarchy node limit reached"), "limited");
}

function typeExportNode(node: TreeNode): HierarchyExportNode {
  return {
    name: node.label,
    description: node.description,
    uri: node.location?.uri.toString(),
    line: node.location ? node.location.range.start.line + 1 : undefined,
    states: hierarchyNodeStates(node.label, node.description),
    kind: node.typeKind,
    relationship: node.typeHierarchyEvidence?.relationship,
    evidence: node.typeHierarchyEvidence
      ? {
          source: node.typeHierarchyEvidence.source,
          method: node.typeHierarchyEvidence.method,
          confidence: node.typeHierarchyEvidence.confidence,
        }
      : undefined,
    children: node.children?.map(typeExportNode) ?? [],
  };
}
