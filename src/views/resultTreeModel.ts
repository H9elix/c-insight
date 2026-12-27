/** Presentation-only tree state. Loading a branch is explicit; activation never loads it. */
export interface ResultTreeDescription {
  key: string;
  label: string;
  description?: string;
  filterText?: string;
  tooltip?: string;
  callLine?: number;
  callHint?: string;
  icon?: string;
  iconColor?: string;
  highlights?: readonly (readonly [number, number])[];
  expandable: boolean;
  initiallyExpanded: boolean;
  navigable: boolean;
  actionable: boolean;
  resolutionToken?: number;
}

export interface ResultTreeRow<T> extends ResultTreeDescription {
  id: string;
  node: T;
  parent?: string;
  depth: number;
  position: number;
  siblings: number;
  expanded: boolean;
  loading?: boolean;
  error?: string;
}

export interface ResultTreeSource<T> {
  roots(): readonly T[];
  describe(node: T): ResultTreeDescription;
  children(node: T): Promise<readonly T[]>;
  prepareExpansion?(node: T): void;
  parent(node: T): T | undefined;
  /** Optional, already-materialized children only; never hydrates lazy branches. */
  loadedChildren?(node: T): readonly T[];
}

export class ResultTreeModel<T extends object> {
  private revision = 0;
  private rows: ResultTreeRow<T>[] = [];
  private byId = new Map<string, ResultTreeRow<T>>();
  private filterEnabled = true;
  private filterRows?: ResultTreeRow<T>[];
  private filterById = new Map<string, ResultTreeRow<T>>();
  private readonly expansion = new Map<string, { expanded: boolean; initial: boolean }>();
  private readonly listeners = new Set<() => void>();
  private readonly expansionListeners = new Set<(node: T, expanded: boolean, loadedOnly?: boolean) => void>();

  constructor(private readonly source: ResultTreeSource<T>) {}

  onChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  onExpansion(listener: (node: T, expanded: boolean, loadedOnly?: boolean) => void): { dispose(): void } {
    this.expansionListeners.add(listener);
    return { dispose: () => this.expansionListeners.delete(listener) };
  }

  snapshot(): readonly ResultTreeRow<T>[] { return this.rows; }
  filterSnapshot(): readonly ResultTreeRow<T>[] | undefined { return this.filterRows; }

  row(id: string): ResultTreeRow<T> | undefined {
    return this.byId.get(id) ?? this.filterById.get(id);
  }

  updateDescription(node: T): ResultTreeRow<T> | undefined {
    const index = this.rows.findIndex(row => row.node === node);
    const previous = this.rows[index] ?? this.filterRows?.find(row => row.node === node);
    if (!previous) return undefined;
    const row = { ...previous, ...this.source.describe(node) };
    if (index >= 0) { this.rows[index] = row; this.byId.set(row.id, row); }
    const filterIndex = this.filterRows?.findIndex(candidate => candidate.id === row.id) ?? -1;
    if (filterIndex >= 0) { this.filterRows![filterIndex] = row; this.filterById.set(row.id, row); }
    return row;
  }

  refresh(): Promise<void> { return this.rebuild("refresh"); }

  private async rebuild(mode: "refresh" | "collapse" | "loaded"): Promise<void> {
    const revision = ++this.revision;
    const next: ResultTreeRow<T>[] = [];
    const visit = async (nodes: readonly T[], parent?: string, depth = 0): Promise<void> => {
      const occurrences = new Map<string, number>();
      for (let index = 0; index < nodes.length && revision === this.revision; index++) {
        const node = nodes[index];
        const description = this.source.describe(node);
        const ordinal = occurrences.get(description.key) ?? 0;
        occurrences.set(description.key, ordinal + 1);
        const id = `${parent ?? ""}/${encodeURIComponent(description.key)}:${ordinal}`;
        const previous = this.expansion.get(id);
        const loaded = mode === "loaded" ? this.source.loadedChildren?.(node) ?? [] : undefined;
        const expanded = description.expandable && mode !== "collapse" && (loaded
          ? loaded.length > 0 && depth < 100
          : previous?.initial === description.initiallyExpanded ? previous.expanded : description.initiallyExpanded);
        if (loaded && expanded && !previous?.expanded) {
          for (const listener of this.expansionListeners) listener(node, true, true);
        }
        this.expansion.set(id, { expanded, initial: description.initiallyExpanded });
        const row: ResultTreeRow<T> = {
          ...description, id, node, parent, depth,
          position: index + 1, siblings: nodes.length, expanded,
        };
        next.push(row);
        if (expanded && depth < 100) {
          try {
            const children = loaded ?? await this.source.children(node);
            if (revision !== this.revision) return;
            await visit(children, id, depth + 1);
          } catch (error) {
            row.error = String(error);
          }
        }
      }
    };
    await visit(this.source.roots());
    if (revision !== this.revision) return;
    this.rows = next;
    this.byId = new Map(next.map((row) => [row.id, row]));
    this.refreshFilterSnapshot();
    // Retain collapsed descendants for subsequent re-expansion, but discard old roots.
    const roots = new Set(next.filter((row) => !row.parent).map((row) => row.id));
    for (const id of this.expansion.keys()) {
      const separator = id.indexOf("/", 1);
      const root = separator < 0 ? id : id.slice(0, separator);
      if (!roots.has(root)) {
        this.expansion.delete(id);
      }
    }
    if (this.expansion.size > 100_000) {
      const visible = new Set(next.map((row) => row.id));
      for (const id of this.expansion.keys()) if (!visible.has(id)) this.expansion.delete(id);
    }
    this.changed();
  }

  async setExpanded(id: string, expanded: boolean): Promise<void> {
    const row = this.row(id);
    if (!row?.expandable || row.expanded === expanded) return;
    if (expanded) this.source.prepareExpansion?.(row.node);
    this.expansion.set(id, { expanded, initial: row.initiallyExpanded });
    row.expanded = expanded;
    row.loading = expanded;
    if (!expanded) {
      this.rows = this.rows.filter((candidate) => !candidate.id.startsWith(`${id}/`));
      this.byId = new Map(this.rows.map((candidate) => [candidate.id, candidate]));
    }
    for (const listener of this.expansionListeners) listener(row.node, expanded);
    this.changed();
    await this.refresh();
  }

  /** Never prepare, reload or synthesize unseen branches, even if initially expanded. */
  expandLoaded(): Promise<void> { return this.rebuild("loaded"); }

  async collapseAll(): Promise<void> {
    for (const state of this.expansion.values()) state.expanded = false;
    for (const row of this.rows) {
      if (row.expanded) {
        row.expanded = false;
        for (const listener of this.expansionListeners) listener(row.node, false);
      }
    }
    await this.rebuild("collapse");
  }

  async reveal(node: T, depth = 0): Promise<string | undefined> {
    const ancestors: T[] = [];
    const seen = new Set<T>([node]);
    let parent = this.source.parent(node);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      ancestors.unshift(parent);
      parent = this.source.parent(parent);
    }
    await this.refresh();
    for (const ancestor of ancestors) {
      const row = this.rows.find((candidate) => candidate.node === ancestor);
      if (row) await this.setExpanded(row.id, true);
    }
    const row = this.rows.find((candidate) => candidate.node === node);
    if (!row) return undefined;
    if (depth > 0) await this.expandToDepth(row.id, Math.min(100, depth));
    return row.id;
  }

  dispose(): void {
    this.revision++;
    this.rows = [];
    this.byId.clear();
    this.filterRows = undefined;
    this.filterById.clear();
    this.expansion.clear();
    this.listeners.clear();
    this.expansionListeners.clear();
  }

  setFilterEnabled(enabled: boolean): void {
    if (this.filterEnabled === enabled) return;
    this.filterEnabled = enabled;
    if (enabled) this.refreshFilterSnapshot();
    else { this.filterRows = undefined; this.filterById.clear(); }
    this.changed();
  }

  private refreshFilterSnapshot(): void {
    if (!this.filterEnabled || !this.source.loadedChildren) return;
    this.filterRows = this.loadedRows();
    this.filterById = new Map(this.filterRows.map(row => [row.id, row]));
  }

  private loadedRows(): ResultTreeRow<T>[] {
    const rows: ResultTreeRow<T>[] = [];
    const ancestors = new Set<T>();
    const visit = (nodes: readonly T[], parent?: string, depth = 0): void => {
      const occurrences = new Map<string, number>();
      for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index];
        if (ancestors.has(node)) continue;
        const description = this.source.describe(node);
        const ordinal = occurrences.get(description.key) ?? 0;
        occurrences.set(description.key, ordinal + 1);
        const id = `${parent ?? ""}/${encodeURIComponent(description.key)}:${ordinal}`;
        rows.push(this.byId.get(id) ?? {
          ...description, id, node, parent, depth,
          position: index + 1, siblings: nodes.length, expanded: false,
        });
        if (depth < 100) {
          ancestors.add(node);
          visit(this.source.loadedChildren!(node), id, depth + 1);
          ancestors.delete(node);
        }
      }
    };
    visit(this.source.roots());
    return rows;
  }

  private async expandToDepth(id: string, depth: number): Promise<void> {
    await this.setExpanded(id, true);
    if (depth <= 1) return;
    const children = this.rows.filter((row) => row.parent === id && row.expandable);
    for (const child of children) await this.expandToDepth(child.id, depth - 1);
  }

  private changed(): void { for (const listener of this.listeners) listener(); }
}
