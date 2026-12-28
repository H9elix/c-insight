export type NavigationMode =
  | "definition"
  | "declaration"
  | "reference"
  | "caller"
  | "callee-definition"
  | "callee-call-site";

export type NavigationSource =
  | "context"
  | "selection"
  | "interaction"
  | "history";

export type NavigationOrigin =
  | "definition"
  | "declaration"
  | "reference"
  | "caller"
  | "callee"
  | "code-preview";

export interface SerializedPosition {
  line: number;
  character: number;
}

export interface SerializedRange {
  start: SerializedPosition;
  end: SerializedPosition;
}

export interface NavigationHistoryInput {
  uri: string;
  range: SerializedRange;
  mode: NavigationMode;
  origin: NavigationOrigin;
  title: string;
  /** Absent on snapshots written before preview visits were tracked. */
  visit?: "automatic" | "manual" | "editor";
}

export interface PreviewScrollState {
  startLine: number;
  endLine: number;
  anchorLine: number;
  anchorOffset: number;
  scrollLeft: number;
}

export interface PreviewDeparture {
  id: number;
  range: SerializedRange;
  title: string;
  scroll?: PreviewScrollState;
}

export interface NavigationHistoryEntry extends NavigationHistoryInput {
  id: number;
  timestamp: number;
  returnPoint?: Pick<PreviewDeparture, "range" | "title">;
  scroll?: PreviewScrollState;
}

export function isPreview(entry: NavigationHistoryInput): boolean {
  return entry.visit === "automatic" || entry.visit === "manual";
}

export function replayTarget(entry: NavigationHistoryEntry): NavigationHistoryInput {
  return entry.returnPoint ? {...entry, ...entry.returnPoint, mode: "reference"} : entry;
}

export class NavigationHistoryStore {
  private entries: NavigationHistoryEntry[] = [];
  private cursor = -1;
  private nextId = 1;
  private readonly unavailable = new WeakSet<NavigationHistoryEntry>();

  constructor(
    private maximumEntries: number,
    private mergeConsecutiveDuplicates: boolean,
  ) {}

  get all(): readonly NavigationHistoryEntry[] {
    return this.entries;
  }

  get current(): NavigationHistoryEntry | undefined {
    return this.entries[this.cursor];
  }

  get canBack(): boolean {
    return !!this.adjacent(-1);
  }

  get canForward(): boolean {
    return !!this.adjacent(1);
  }

  adjacent(delta: -1 | 1, fromId?: number): NavigationHistoryEntry | undefined {
    const start = fromId === undefined ? this.cursor : this.entries.findIndex(item => item.id === fromId);
    if (start < 0) return undefined;
    for (let i = start + delta; i >= 0 && i < this.entries.length; i += delta) {
      if (isPreview(this.entries[i]) && !this.unavailable.has(this.entries[i])) return this.entries[i];
    }
    return undefined;
  }

  markUnavailable(entry: NavigationHistoryEntry): void {
    // Keep it selectable from the list in case the file is restored.
    this.unavailable.add(entry);
  }

  configure(
    maximumEntries: number,
    mergeConsecutiveDuplicates: boolean,
  ): void {
    this.maximumEntries = maximumEntries;
    this.mergeConsecutiveDuplicates = mergeConsecutiveDuplicates;
    this.trim();
  }

  add(
    input: NavigationHistoryInput,
    timestamp = Date.now(),
    departure?: PreviewDeparture,
  ): NavigationHistoryEntry {
    const active = this.current;
    if (isPreview(input) && active) {
      // A repaint, or a change of label at the same location, is not a new visit.
      if (samePosition(replayTarget(active), input)) {
        if (!active.returnPoint && this.mergeConsecutiveDuplicates && sameNavigation(active, input)) {
          active.title = input.title;
          active.timestamp = timestamp;
        }
        return active;
      }
      if (departure?.id === active.id) {
        active.returnPoint = {range: departure.range, title: departure.title};
        if (departure.scroll) active.scroll = departure.scroll;
      }
      if (this.cursor < this.entries.length - 1) {
        this.entries = this.entries.filter((item, index) => index <= this.cursor || !isPreview(item));
      }
    }
    const previous = this.entries.at(-1);
    if (
      previous &&
      this.mergeConsecutiveDuplicates &&
      input.visit === "editor" && previous.visit === "editor" &&
      sameNavigation(previous, input)
    ) {
      const merged = { ...previous, ...input, timestamp };
      this.entries[this.entries.length - 1] = merged;
      return merged;
    }
    const entry: NavigationHistoryEntry = {
      ...input,
      id: this.nextId++,
      timestamp,
    };
    this.entries.push(entry);
    if (isPreview(entry)) this.cursor = this.entries.length - 1;
    this.trim();
    return entry;
  }

  select(id: number): NavigationHistoryEntry | undefined {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index < 0 || !isPreview(this.entries[index])) {
      return undefined;
    }
    this.cursor = index;
    this.unavailable.delete(this.entries[index]);
    return this.entries[index];
  }

  back(): NavigationHistoryEntry | undefined {
    const entry = this.adjacent(-1);
    return entry && this.select(entry.id);
  }

  forward(): NavigationHistoryEntry | undefined {
    const entry = this.adjacent(1);
    return entry && this.select(entry.id);
  }

  clear(): void {
    this.entries = [];
    this.cursor = -1;
  }

  restore(
    entries: readonly NavigationHistoryEntry[],
    currentId?: number,
  ): void {
    this.entries = entries
      .filter((entry) => validEntry(entry))
      .map(entry => ({...entry, scroll: validScroll(entry.scroll)}));
    this.nextId =
      this.entries.reduce((maximum, entry) => Math.max(maximum, entry.id), 0) +
      1;
    this.cursor = -1;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (!isPreview(this.entries[i])) continue;
      if (this.cursor < 0) this.cursor = i;
      if (this.entries[i].id === currentId) { this.cursor = i; break; }
    }
    this.trim();
  }

  private trim(): void {
    const overflow = Math.max(0, this.entries.length - this.maximumEntries);
    if (overflow === 0) {
      return;
    }
    const current = this.current;
    this.entries.splice(0, overflow);
    if (current && this.cursor < overflow) this.entries[0] = current;
    this.cursor = current ? Math.max(0, this.cursor - overflow) : -1;
  }
}

function validRange(range?: SerializedRange): boolean {
  return !!range && [range.start, range.end].every(position =>
    Number.isSafeInteger(position?.line) && position.line >= 0 &&
    Number.isSafeInteger(position?.character) && position.character >= 0);
}

// Only pass known numeric fields from the workspace snapshot to the Webview.
function validScroll(value?: PreviewScrollState): PreviewScrollState | undefined {
  if (!value) return undefined;
  const {startLine, endLine, anchorLine, anchorOffset, scrollLeft} = value;
  if (![startLine, endLine, anchorLine].every(Number.isSafeInteger) ||
      startLine < 0 || anchorLine < startLine || anchorLine > endLine ||
      !Number.isFinite(anchorOffset) || !Number.isFinite(scrollLeft) || anchorOffset < 0 || scrollLeft < 0) return undefined;
  return {startLine, endLine, anchorLine, anchorOffset, scrollLeft};
}

function validEntry(entry: NavigationHistoryEntry): boolean {
  return (
    !!entry &&
    Number.isInteger(entry.id) &&
    entry.id > 0 &&
    typeof entry.uri === "string" &&
    typeof entry.title === "string" &&
    typeof entry.timestamp === "number" &&
    validRange(entry.range) &&
    (!entry.returnPoint || (validRange(entry.returnPoint.range) && typeof entry.returnPoint.title === "string"))
  );
}

export function navigationOrigin(
  mode: NavigationMode,
  source: NavigationSource,
): NavigationOrigin {
  if (source === "interaction") {
    return "code-preview";
  }
  switch (mode) {
    case "definition":
      return "definition";
    case "declaration":
      return "declaration";
    case "reference":
      return "reference";
    case "caller":
      return "caller";
    case "callee-definition":
    case "callee-call-site":
      return "callee";
  }
}

function sameNavigation(
  left: NavigationHistoryInput,
  right: NavigationHistoryInput,
): boolean {
  return samePosition(left, right) && left.mode === right.mode && left.origin === right.origin;
}

function samePosition(
  left: NavigationHistoryInput,
  right: NavigationHistoryInput,
): boolean {
  return (
    left.uri === right.uri &&
    left.range.start.line === right.range.start.line &&
    left.range.start.character === right.range.start.character &&
    left.range.end.line === right.range.end.line &&
    left.range.end.character === right.range.end.character
  );
}
