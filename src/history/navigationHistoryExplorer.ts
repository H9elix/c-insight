import * as vscode from "vscode";
import { LocationResult } from "../models/types";
import { MutableTreeProvider, TreeNode } from "../views/treeNode";
import {
  NavigationHistoryEntry,
  NavigationHistoryStore,
  NavigationMode,
  NavigationOrigin,
  NavigationSource,
  PreviewDeparture,
  PreviewScrollState,
  navigationOrigin,
  replayTarget,
} from "./navigationHistoryModel";
import type { HistorySessionState } from "../session/workspaceSession";

type HistoryFilter = "all" | NavigationOrigin;

export class NavigationHistoryExplorer implements vscode.Disposable {
  readonly provider = new MutableTreeProvider();
  private readonly store: NavigationHistoryStore;
  private filter: HistoryFilter = "all";
  private visible = false;
  private readonly availability = new vscode.EventEmitter<void>();
  readonly onDidChangeAvailability = this.availability.event;
  private lastBack = false;
  private lastForward = false;
  private readonly scrolled = new Map<number, NavigationHistoryEntry>();

  constructor() {
    const config = vscode.workspace.getConfiguration("cInsight.history");
    this.store = new NavigationHistoryStore(
      config.get<number>("maximumEntries", 200),
      config.get<boolean>("mergeConsecutiveDuplicates", true),
    );
    this.publish();
  }

  get canBack(): boolean {
    return this.store.canBack;
  }

  get canForward(): boolean {
    return this.store.canForward;
  }

  get current(): NavigationHistoryEntry | undefined { return this.store.current; }

  entry(id: number): NavigationHistoryEntry | undefined {
    return this.store.all.find(item => item.id === id);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) this.publish();
  }

  record(
    location: LocationResult,
    mode: NavigationMode,
    title: string,
    source: Exclude<NavigationSource, "history"> | "editor",
    departure?: PreviewDeparture,
  ): NavigationHistoryEntry {
    const entry = this.store.add({
      uri: location.uri.toString(),
      range: serializeRange(location.range),
      mode,
      origin: navigationOrigin(mode, source === "editor" ? "selection" : source),
      visit: source === "editor" ? "editor" : source === "context" ? "automatic" : "manual",
      title,
    }, Date.now(), departure);
    if (departure?.scroll) this.saveScroll(departure.id, departure.scroll);
    this.publish();
    return entry;
  }

  saveScroll(id: number, scroll: PreviewScrollState): void {
    const entry = this.store.current?.id === id ? this.store.current : this.entry(id);
    if (!entry) return;
    entry.scroll = scroll;
    this.scrolled.delete(id);
    this.scrolled.set(id, entry);
    this.limitScroll();
  }

  private limitScroll(): void {
    const maximum = vscode.workspace.getConfiguration("cInsight.codePreview").get<number>("maximumScrollPositions", 100);
    for (const [id, entry] of this.scrolled) {
      if (this.scrolled.size <= maximum) break;
      delete entry.scroll;
      this.scrolled.delete(id);
    }
  }

  invalidateScroll(uri: string): void {
    for (const [id, entry] of this.scrolled) {
      if (entry.uri === uri) {
        delete entry.scroll;
        this.scrolled.delete(id);
      }
    }
  }

  adjacent(delta: -1 | 1, fromId?: number): NavigationHistoryEntry | undefined {
    return this.store.adjacent(delta, fromId);
  }

  markUnavailable(entry: NavigationHistoryEntry): void {
    this.store.markUnavailable(entry);
    this.publish();
  }

  select(id: number): NavigationHistoryEntry | undefined {
    const entry = this.store.select(id);
    this.publish();
    return entry;
  }

  clear(): void {
    this.store.clear();
    this.scrolled.clear();
    this.publish();
  }

  async chooseFilter(): Promise<void> {
    const options: Array<{
      label: string;
      value: HistoryFilter;
      description: string;
    }> = [
      { label: vscode.l10n.t("All"), value: "all", description: vscode.l10n.t("All navigation entries") },
      {
        label: vscode.l10n.t("Definitions"),
        value: "definition",
        description: vscode.l10n.t("Definition navigation"),
      },
      {
        label: vscode.l10n.t("Declarations"),
        value: "declaration",
        description: vscode.l10n.t("Declaration navigation"),
      },
      {
        label: vscode.l10n.t("References"),
        value: "reference",
        description: vscode.l10n.t("Reference navigation"),
      },
      { label: vscode.l10n.t("Callers"), value: "caller", description: vscode.l10n.t("Caller navigation") },
      { label: vscode.l10n.t("Callees"), value: "callee", description: vscode.l10n.t("Callee navigation") },
      {
        label: vscode.l10n.t("Code Preview"),
        value: "code-preview",
        description: vscode.l10n.t("Definitions followed inside Code Preview"),
      },
    ];
    const picked = await vscode.window.showQuickPick(options, {
      title: vscode.l10n.t("C Insight: Navigation History Filter"),
      placeHolder: vscode.l10n.t("Current: {value}", { value: this.filter }),
    });
    if (picked) {
      this.filter = picked.value;
      this.publish();
    }
  }

  configurationChanged(): void {
    const config = vscode.workspace.getConfiguration("cInsight.history");
    this.store.configure(
      config.get<number>("maximumEntries", 200),
      config.get<boolean>("mergeConsecutiveDuplicates", true),
    );
    this.publish();
  }

  sessionState(): HistorySessionState {
    return {
      entries: [...this.store.all],
      currentId: this.store.current?.id,
      filter: this.filter,
    };
  }

  restoreSession(state: HistorySessionState | undefined): void {
    if (!state) {
      return;
    }
    this.store.restore(state.entries, state.currentId);
    this.scrolled.clear();
    for (const entry of this.store.all) if (entry.scroll) this.scrolled.set(entry.id, entry);
    this.limitScroll();
    if (
      [
        "all",
        "definition",
        "declaration",
        "reference",
        "caller",
        "callee",
        "code-preview",
      ].includes(state.filter)
    ) {
      this.filter = state.filter as HistoryFilter;
    }
    this.publish();
  }

  entryLocation(entry: NavigationHistoryEntry): LocationResult {
    const {range} = replayTarget(entry);
    return {
      uri: vscode.Uri.parse(entry.uri),
      range: new vscode.Range(
        range.start.line,
        range.start.character,
        range.end.line,
        range.end.character,
      ),
    };
  }

  dispose(): void {
    this.availability.dispose();
    this.provider.dispose();
  }

  private publish(): void {
    if (this.canBack !== this.lastBack || this.canForward !== this.lastForward) {
      this.lastBack = this.canBack;
      this.lastForward = this.canForward;
      this.availability.fire();
    }
    if (!this.visible) return;
    const currentId = this.store.current?.id;
    const entries = [...this.store.all]
      .filter((entry) => this.filter === "all" || entry.origin === this.filter)
      .reverse();
    if (entries.length === 0) {
      this.provider.setRoots([
        {
          label:
            this.store.all.length === 0
              ? vscode.l10n.t("No navigation history")
              : vscode.l10n.t("No history matches the current filter"),
          icon: new vscode.ThemeIcon("info"),
        },
      ]);
      return;
    }
    this.provider.setRoots(
      entries.map((entry) => this.treeNode(entry, entry.id === currentId)),
    );
  }

  private treeNode(
    entry: NavigationHistoryEntry,
    current: boolean,
  ): TreeNode {
    const location = this.entryLocation(entry);
    const relative = vscode.workspace.asRelativePath(location.uri);
    const target = replayTarget(entry);
    const visit = entry.visit === "automatic" ? vscode.l10n.t("Automatic preview")
      : entry.visit === "manual" ? vscode.l10n.t("Manual preview")
      : entry.visit === "editor" ? vscode.l10n.t("Editor only") : vscode.l10n.t("Legacy entry");
    const detail = visit + " · " + historyOriginLabel(entry.origin);
    return {
      id: `history:${entry.id}`,
      label: target.title,
      description: `${detail} · ${relative}:${location.range.start.line + 1}${current ? vscode.l10n.t(" · current") : ""}`,
      tooltip:
        `${location.uri.fsPath}:${location.range.start.line + 1}:${location.range.start.character + 1}\n` +
        `${detail} · ${entry.title}:${entry.range.start.line + 1} · ${new Date(entry.timestamp).toLocaleString()}`,
      icon: new vscode.ThemeIcon(historyOriginIcon(entry.origin)),
      location,
      previewMode: target.mode,
      previewTitle: target.title,
      navigationSource: "history",
      historyEntryId: entry.id,
      contextValue: "historyLocation",
    };
  }
}

function serializeRange(range: vscode.Range): {
  start: { line: number; character: number };
  end: { line: number; character: number };
} {
  return {
    start: {
      line: range.start.line,
      character: range.start.character,
    },
    end: {
      line: range.end.line,
      character: range.end.character,
    },
  };
}

function historyOriginLabel(origin: NavigationOrigin): string {
  switch (origin) {
    case "definition":
      return vscode.l10n.t("Definition");
    case "declaration":
      return vscode.l10n.t("Declaration");
    case "reference":
      return vscode.l10n.t("Reference");
    case "caller":
      return vscode.l10n.t("Caller");
    case "callee":
      return vscode.l10n.t("Callee");
    case "code-preview":
      return vscode.l10n.t("Code Preview");
  }
}

function historyOriginIcon(origin: NavigationOrigin): string {
  switch (origin) {
    case "definition":
      return "symbol-function";
    case "declaration":
      return "symbol-interface";
    case "reference":
      return "references";
    case "caller":
      return "call-incoming";
    case "callee":
      return "call-outgoing";
    case "code-preview":
      return "preview";
  }
}
