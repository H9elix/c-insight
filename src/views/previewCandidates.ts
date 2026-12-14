import type { Position, Uri } from "vscode";
import type { LocationResult } from "../models/types";

export interface PreviewOrigin {
  uri: Uri;
  position: Position;
  name: string;
  version?: number;
}

export const candidateGroups = ["definition", "declaration", "workspace"] as const;
export type CandidateGroup = typeof candidateGroups[number];

export interface CandidateSymbol {
  name: string;
  container?: string;
  kind: number;
  path: string;
  location: LocationResult;
}

export interface PreviewCandidate {
  group: CandidateGroup;
  index: number;
  location: LocationResult;
  symbol?: CandidateSymbol;
}

/** A provider may append a parameter list or include a namespace in its name. */
export function bareSymbolName(value: string): string {
  const name = value.split("(", 1)[0].trim().split("::").at(-1)!.trim();
  return /^[\p{ID_Start}_][\p{ID_Continue}]*$/u.test(name) ? name : "";
}

function key({uri, range}: LocationResult): string {
  return JSON.stringify([uri.toString(), range.start.line, range.start.character]);
}

/** Keep the provider's original ranges (including built-in source proofs). */
export class PreviewCandidates {
  readonly groups: Record<CandidateGroup, PreviewCandidate[]> = {definition: [], declaration: [], workspace: []};
  private readonly byPosition = new Map<string, PreviewCandidate>();

  constructor(
    readonly origin: PreviewOrigin,
    readonly definitions: readonly LocationResult[],
    readonly declarations?: readonly LocationResult[],
    symbols?: readonly CandidateSymbol[],
  ) {
    for (const location of definitions) this.add("definition", location);
    for (const location of declarations ?? []) this.add("declaration", location);
    if (symbols) {
      const matches = symbols.filter(symbol => origin.name && bareSymbolName(symbol.name) === origin.name);
      matches.sort((a, b) => a.path.localeCompare(b.path) ||
        a.location.range.start.line - b.location.range.start.line ||
        a.location.range.start.character - b.location.range.start.character);
      for (const symbol of matches) this.add("workspace", symbol.location, symbol);
    }
    this.workspaceLoaded = symbols !== undefined;
  }

  readonly workspaceLoaded: boolean;

  private add(group: CandidateGroup, location: LocationResult, symbol?: CandidateSymbol): void {
    const id = key(location);
    const existing = this.byPosition.get(id);
    if (existing) {
      existing.symbol ??= symbol;
      return;
    }
    const row = {group, location, index: this.groups[group].length, symbol};
    this.groups[group].push(row);
    this.byPosition.set(id, row);
  }

  find(location: LocationResult): PreviewCandidate | undefined {
    return this.byPosition.get(key(location));
  }

  step(current: PreviewCandidate, delta: -1 | 1): PreviewCandidate {
    const group = this.groups[current.group];
    return group[(current.index + delta + group.length) % group.length];
  }

  includesFile(uri: string): boolean {
    return this.origin.uri.toString() === uri ||
      candidateGroups.some(group => this.groups[group].some(row => row.location.uri.toString() === uri));
  }
}
