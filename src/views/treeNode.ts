import * as vscode from "vscode";
import { CallNode, LocationResult } from "../models/types";
import type { NavigationMode } from "../history/navigationHistoryModel";
import type { NavigationSource } from "../history/navigationHistoryModel";
import type { TypeHierarchyEvidence } from "../utils/typeHierarchy";
import type { MemberCallerOccurrenceScope } from "../callHierarchy/memberCallerScopeModel";
import type { PreviewCandidates } from "./previewCandidates";
import {
  ViewStatusKind,
  viewStatusPresentation,
} from "../utils/viewStatusModel";

export interface TreeNode {
  id?: string;
  label: string;
  labelHighlights?: Array<[number, number]>;
  filterText?: string;
  description?: string;
  tooltip?: string | vscode.MarkdownString;
  icon?: vscode.ThemeIcon;
  collapsibleState?: vscode.TreeItemCollapsibleState;
  children?: TreeNode[];
  location?: LocationResult;
  previewMode?: NavigationMode;
  previewTitle?: string;
  previewCandidates?: PreviewCandidates;
  navigationSource?: NavigationSource;
  historyEntryId?: number;
  contextValue?: string;
  loadChildren?: () => Promise<TreeNode[]>;
  /** Optional lazy cache generation; a change alone never emits a tree event. */
  childrenRevision?: () => number | undefined;
  resolveVisible?: () => Promise<void>;
  command?: vscode.Command;
  callKey?: string;
  callDepth?: number;
  callNode?: CallNode;
  callPath?: string;
  callSupplement?:
    | "call-declaration"
    | "local-definition"
    | "member-scope-heading"
    | "macro-use";
  callRelationship?: "macro-use";
  callOccurrenceScope?: MemberCallerOccurrenceScope;
  callSymbolLocations?: {
    definitions: LocationResult[];
    declarations: LocationResult[];
  };
  parent?: TreeNode;
  bookmarkId?: string;
  bookmarkGroup?: string;
  includeFileUri?: vscode.Uri;
  typeHierarchyEvidence?: TypeHierarchyEvidence;
  typeKind?: string;
  typeDepth?: number;
  typePath?: string[];
}

export function viewStatusNode(
  label: string,
  kind: ViewStatusKind,
  options: Pick<TreeNode, "description" | "tooltip" | "command"> & {
    contextValue?: string;
  } = {},
): TreeNode {
  const presentation = viewStatusPresentation(kind);
  return {
    label,
    description: options.description,
    tooltip: options.tooltip,
    command: options.command,
    icon: new vscode.ThemeIcon(presentation.icon),
    contextValue: options.contextValue ?? presentation.contextValue,
  };
}

export class MutableTreeProvider
  implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable
{
  private roots: TreeNode[] = [];
  private setupRows?: TreeNode[];
  setSetupRows(rows?: TreeNode[]): void {
    if (rows || this.setupRows) {
      this.setupRows = rows;
      this.emitter.fire();
    }
  }
  private interactionScope = "unregistered";
  private readonly pendingChildren = new WeakMap<TreeNode, Promise<TreeNode[]>>();
  private readonly childrenRevisions = new WeakMap<TreeNode, number | undefined>();
  private readonly reloadChildren = new WeakSet<TreeNode>();
  private readonly emitter = new vscode.EventEmitter<
    TreeNode | undefined | null | void
  >();

  readonly onDidChangeTreeData = this.emitter.event;

  setInteractionScope(scope: string): void {
    this.interactionScope = scope;
  }

  setRoots(roots: TreeNode[]): void {
    this.roots = roots;
    const seen = new Set<TreeNode>();
    const queue = roots.map((node) => ({ node, parent: undefined as TreeNode | undefined }));
    while (queue.length) {
      const { node, parent } = queue.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      node.parent = parent;
      for (const child of node.children ?? []) queue.push({ node: child, parent: node });
    }
    this.emitter.fire();
  }

  clear(): void {
    this.setRoots([]);
  }

  getRoots(): TreeNode[] {
    return this.setupRows ?? this.roots;
  }

  refresh(node?: TreeNode): void {
    this.emitter.fire(node);
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    const item = new vscode.TreeItem(
      node.labelHighlights
        ? { label: node.label, highlights: node.labelHighlights }
        : node.label,
      node.collapsibleState ??
        (node.children || node.loadChildren
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None),
    );
    item.id = node.id;
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.iconPath = node.icon;
    item.contextValue = node.contextValue;
    if (node.command) {
      item.command = node.command;
    } else if (node.location) {
      item.command = {
        command: "cInsight.activateTreeLocation",
        title: "Preview or Open",
        arguments: [node, this.interactionScope],
      };
      item.contextValue = node.contextValue ?? "location";
    }
    if (node.resolveVisible) {
      const resolve = node.resolveVisible;
      node.resolveVisible = undefined;
      void resolve().then(
        () => this.refresh(node),
        () => undefined,
      );
    }
    return item;
  }

  async getChildren(node?: TreeNode): Promise<TreeNode[]> {
    if (!node) {
      return this.getRoots();
    }
    const revision = node.childrenRevision?.();
    if (node.loadChildren && (!node.children || this.reloadChildren.has(node))) {
      let pending = this.pendingChildren.get(node);
      if (!pending) {
        const load = node.loadChildren;
        pending = Promise.resolve().then(load).then(children => {
          node.children = children;
          this.reloadChildren.delete(node);
          if (node.childrenRevision) this.childrenRevisions.set(node, revision);
          else node.loadChildren = undefined;
          return children;
        });
        this.pendingChildren.set(node, pending);
      }
      try {
        await pending;
      } finally {
        if (this.pendingChildren.get(node) === pending) this.pendingChildren.delete(node);
      }
    }
    const children = node.children ?? [];
    for (const child of children) {
      child.parent = node;
    }
    return children;
  }

  /** Called only by an actual expand action, not paint/description refreshes. */
  prepareExpansion(node: TreeNode): void {
    if (node.childrenRevision && this.childrenRevisions.get(node) !== node.childrenRevision()) {
      this.reloadChildren.add(node);
    }
  }

  getParent(node: TreeNode): TreeNode | undefined {
    return node.parent;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
