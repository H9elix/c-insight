import type { BuiltinProgress, BuiltinTimings } from "./indexProgress";

/** Serializable, UTF-16 source positions shared by the worker and extension host. */
export interface SourcePosition { line: number; character: number }
export interface SourceRange { start: SourcePosition; end: SourcePosition }
export interface IndexedScope { id: string; parent?: string; start: number; end: number; container?: string }
/** Additional facts for presentation. Never change SymbolKind or navigation identity. */
export enum SymbolFact {
  Parameter = 1,
  Method = 2,
  Static = 4,
  Readonly = 8,
  FunctionPointer = 16,
}
export enum UseFact {
  PrototypeParameter = 1,
  Member = 2,
  Modification = 4,
  WrappedCallee = 8,
  TypeName = 16,
  Tag = 32,
}
export interface IndexedSymbol {
  id: string; name: string; qualifiedName: string; kind: number;
  uri: string; range: SourceRange; selectionRange: SourceRange;
  start: number; end: number; nameStart: number; scope: string;
  container?: string; typeName?: string; definition: boolean;
  local: boolean; fileLocal: boolean; signature: string;
  facts?: number;
}
export interface IndexedOccurrence {
  facts?: number;
  name: string; range: SourceRange; start: number; scope: string;
  owner?: string; call: boolean; member?: string[]; qualifier?: string;
  /** [declared type, ...outer fields] for .field initializers. Empty means unknown, never lexical. */
  initializer?: string[];
}
export interface IndexedFile {
  uri: string; hash: string; language: "c" | "cpp"; errors: number;
  symbols: IndexedSymbol[]; occurrences: IndexedOccurrence[]; scopes: IndexedScope[];
}
export interface BuiltinIndexStats {
  heap?: { used: number; limit: number };
  protection?: { kind: "heap" | "token" | "work"; operation: string; uri?: string; skipped?: number };
  needsConsent?: boolean;
  needsRebuild?: boolean;
  workerFailed?: boolean;
  progress?: BuiltinProgress; timings?: BuiltinTimings;
  state: "idle" | "indexing" | "ready" | "failed";
  files: number; symbols: number; occurrences: number;
  parsed: number; reused: number; skipped: number; parseErrorFiles: number;
  cacheLoaded: boolean; cacheSaved: boolean; detail?: string;
  cacheMode?: "project" | "memory"; cacheFile?: string; cacheWarning?: string;
  persistence?: "idle" | "pending" | "saving";
  updateMode?: "full" | "incremental" | "rebuild"; checked?: number; fullScans?: number;
  encodings?: Record<string, number>; encodingFallbacks?: number; guessedFiles?: number;
  gb18030Files?: number; manualEncodingFiles?: number;
  skipReasons?: Partial<Record<BuiltinSkipReason, number>>;
  ignoredReasons?: Partial<Record<BuiltinSkipReason, number>>;
  skipRevision?: number;
  modelBytes?: number; maximumBytes?: number; maximumFileSize?: number; budgetSkippedBytes?: number;
  configuredBudget?: { bytes: number; source: "workspace" | "user" | "default" };
  available?: boolean; generation?: number; updating?: boolean; updateError?: string; pendingChanges?: boolean;
}

/** An invalidated index may report "indexing" before a batch actually starts. */
export function builtinWaitingState(stats?: BuiltinIndexStats): "load" | "update" | undefined {
  if (!stats || stats.available || stats.needsConsent || stats.progress ||
      stats.state === "failed" || stats.workerFailed || stats.updateError) return;
  return stats.state === "indexing" || stats.generation ? "update" : "load";
}

export type BuiltinSkipReason = "encoding" | "binary" | "size" | "read" | "budget" | "parse";
export interface BuiltinSkippedFile {
  uri: string; reason: BuiltinSkipReason; size?: number; modelBytes?: number; warning?: string; canTryGB18030?: boolean;
}
export const SKIP_PAGE_SIZE = 100;
export type SkipGroup = BuiltinSkipReason | "ignored";
export interface IgnoreRule { uri: string; reason: BuiltinSkipReason }
export interface IndexedEncoding { uri: string; encoding: string }
export const INDEX_ENCODINGS = ["gbk", "gb18030", "gb2312", "utf8", "utf16le", "utf16be", "big5", "shiftjis"] as const;
export type IndexEncoding = typeof INDEX_ENCODINGS[number];
export function ignoredCount(stats: BuiltinIndexStats): number {
  return Object.values(stats.ignoredReasons ?? {}).reduce((a, b) => a + b, 0);
}
export function activeCount(stats: BuiltinIndexStats, reason: BuiltinSkipReason): number {
  return (stats.skipReasons?.[reason] ?? 0) - (stats.ignoredReasons?.[reason] ?? 0);
}
export function actionableSkips(stats: BuiltinIndexStats): number {
  return Math.max(0, stats.skipped - (stats.skipReasons?.binary ?? 0) - ignoredCount(stats));
}
export interface SkipPage { revision: number; reason: SkipGroup; offset: number }
/** Committed disk coverage, independent of any unsaved editor overlay. */
export type FileCoverage = "indexed" | "missing" | { reason: BuiltinSkipReason; size?: number; ignored: boolean };
export const emptyBuiltinStats = (): BuiltinIndexStats => ({
  state: "idle", files: 0, symbols: 0, occurrences: 0, parsed: 0, reused: 0,
  skipped: 0, parseErrorFiles: 0, cacheLoaded: false, cacheSaved: false,
});
export const BUILTIN_EXTENSIONS = /\.(?:c|h|cc|cpp|cxx|hpp|hh|hxx|inl|inc)$/i;
export const BUILTIN_GLOB = "**/*.{c,h,cc,cpp,cxx,hpp,hh,hxx,inl,inc,C,H,CPP,HPP}";
export const BUILTIN_SCHEMA = "c-insight-builtin-v7-tokens-c0.24.1-cpp0.23.4";
