import * as vscode from "vscode";
import type {
  CallHierarchyItem,
  DocumentSymbol,
  SymbolInformation,
} from "vscode-languageclient/node";
import type { MemberCallerScope } from "../callHierarchy/memberCallerScopeModel";
import type { MacroCallerScope } from "../callHierarchy/macroCallerScopeModel";

export type ClangdState =
  | "stopped"
  | "locating"
  | "starting"
  | "indexing"
  | "ready"
  | "restarting"
  | "failed";

export interface LocationResult {
  uri: vscode.Uri;
  range: vscode.Range;
}

export interface ReferenceGroup {
  uri: vscode.Uri;
  locations: LocationResult[];
}

export interface CallNode {
  key: string;
  raw: CallHierarchyItem;
  recursive?: boolean;
  memberCallerScope?: MemberCallerScope;
  macroCallerScope?: MacroCallerScope;
  expandedMacroTarget?: boolean;
  syntheticMacroRoot?: boolean;
  syntheticMemberRoot?: boolean;
  /** The function that owns a local variable or parameter, not a call edge. */
  localOwner?: CallHierarchyItem;
}

export type LspSymbol = DocumentSymbol | SymbolInformation;

export interface SymbolContext {
  uri: vscode.Uri;
  position: vscode.Position;
  generation: number;
  definitions: LocationResult[];
  declarations: LocationResult[];
  references: LocationResult[];
  callRoots: CallNode[];
  hover?: string;
  name?: string;
  qualifiedName?: string;
  symbolId?: string;
  incomingCount?: number;
  outgoingCount?: number;
  detailsPending?: boolean;
  referencesRequested?: boolean;
  incomingRequested?: boolean;
  outgoingRequested?: boolean;
}

export interface ViewUpdateIntent {
  manualReferences?: boolean;
  manualCallHierarchy?: boolean;
  manualCallDirection?: "incoming" | "outgoing";
}
