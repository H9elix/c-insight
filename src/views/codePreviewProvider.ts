import { logger } from "../diagnostics/logger";
import { PreviewTextMate } from "./previewTextMate";
import { builtinLegend } from "../builtin/semanticTokens";
import type { SyntaxSpan } from "./previewTextMateWorker";
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { CONTEXT_KEYS, INTERNAL_COMMANDS, VIEWS } from "../ids";
import { AnalysisService } from "../analysis/analysisService";
import { NavigationHistoryExplorer } from "../history/navigationHistoryExplorer";
import {
  isPreview,
  NavigationHistoryEntry,
  NavigationMode,
  NavigationSource,
  PreviewDeparture,
  PreviewScrollState,
  replayTarget,
} from "../history/navigationHistoryModel";
import { LocationResult } from "../models/types";
import type { PreviewSessionState } from "../session/workspaceSession";
import { runtimeDiagnostics } from "../diagnostics/runtimeDiagnostics";
import { sameDefinitionLocation } from "../utils/definitionLocation";
import { showEditorLocation } from "../utils/editorNavigation";
import { assertSourceLocation, openSourceDocument, SourceEncodingMismatch } from "../utils/sourceLocationGuard";
import { reportViewActionError } from "../utils/viewActionError";
import { sourceProof } from "../builtin/sourceProvenance";
import {
  expandPreviewRange,
  initialPreviewRange,
  PreviewLoadDirection,
  restorePreviewRange,
} from "./previewRange";
import {
  escapeHtml,
  decodeSemanticTokens,
  highlightCppLine,
  highlightSemanticLine,
  renderSyntaxLine,
  highlightTarget,
  SemanticTokenSpan,
} from "./sourceHighlight";
import { PreviewClearGuard } from "./previewClearGuard";
import { PreviewOwnership } from "./previewOwnership";
import { builtinPreviewTimeout, PREVIEW_CONTENT_SETTINGS, previewColorStyle } from "./previewColors";
import { previewHeader, type PreviewHeader } from "./previewHeader";
import { PREVIEW_HEADER_CLIENT } from "./previewHeaderClient";
import { PreviewCandidates, type PreviewCandidate } from "./previewCandidates";
import { pickCandidate, previewOrigin, supplementCandidates } from "./previewCandidatePicker";
export type PreviewMode = NavigationMode;
export type ExplicitPreviewSource = Exclude<NavigationSource, "context">;

interface PreviewState {
  visit: PreviewVisit;
  mode: PreviewMode;
  title: string;
  location: LocationResult;
  candidates?: PreviewCandidates;
  session?: number;
}

/** All presentations share a visit, but acknowledge their own HTML document. */
interface PreviewVisit {
  source: NavigationSource;
  departure?: PreviewDeparture;
  entryId?: number;
  confirmed?: boolean;
}

interface RenderedDocument {
  renderId: number;
  visit: PreviewVisit;
  ready?: boolean;
  document: vscode.TextDocument;
  version: number;
  startLine: number;
  endLine: number;
  target: LocationResult;
}

interface PreviewMessage {
  renderId?: unknown;
  action?: unknown;
  type?: unknown;
  session?: unknown;
  line?: unknown;
  character?: unknown;
  selection?: unknown;
  direction?: unknown;
  anchorLine?: unknown;
  anchorOffset?: unknown;
  scrollLeft?: unknown;
}

interface SemanticTokenDocument {
  data: Uint32Array;
  legend: vscode.SemanticTokensLegend;
}

type SemanticFailure = "unavailable" | "notReady" | "timeout" | "empty" | "failed" | "decode";
class SemanticTimeout extends Error {}

export interface PreviewColorResult {
  readonly semantic: boolean;
  readonly syntax: boolean;
  readonly syntaxUnavailable: boolean;
  readonly reason?: SemanticFailure | "disabled" | "noMatch";
}

interface SemanticTokenCacheEntry {
  promise: Promise<SemanticTokenDocument | SemanticFailure>;
  byteLength?: number;
}

export class CodePreviewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private view?: vscode.WebviewView;
  private readonly shared: { state?: PreviewState; locked: boolean; locationGeneration: number; definitionGeneration: number; definitionCancellation?: vscode.CancellationTokenSource; definitionOwner?: CodePreviewProvider };
  private get state(): PreviewState | undefined { return this.shared.state; }
  private set state(value: PreviewState | undefined) { this.shared.state = value; }
  private rendered?: RenderedDocument;
  private get locked(): boolean { return this.shared.locked; }
  private set locked(value: boolean) { this.shared.locked = value; }
  private get definitionGeneration(): number { return this.shared.definitionGeneration; }
  private set definitionGeneration(value: number) { this.shared.definitionGeneration = value; }
  private get definitionCancellation(): vscode.CancellationTokenSource | undefined { return this.shared.definitionCancellation; }
  private set definitionCancellation(value: vscode.CancellationTokenSource | undefined) { this.shared.definitionCancellation = value; }
  private documentChangeTimer?: NodeJS.Timeout;
  private renderGeneration = 0;
  private colorRequest?: vscode.CancellationTokenSource;
  private disposed = false;
  private loadingMore = false;
  private colorWarning?: string;
  private readonly syntax: PreviewTextMate;
  private readonly semanticTokens: Map<
    string,
    SemanticTokenCacheEntry
  >;
  private readonly scrollStates = new Map<string, PreviewScrollState>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly visibilityEmitter = new vscode.EventEmitter<void>();
  private readonly colorEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeColorResult = this.colorEmitter.event;
  private lastColorResult?: PreviewColorResult;
  get colorResult(): PreviewColorResult | undefined { return this.owner?.colorResult ?? this.lastColorResult; }

  private recordColors(result: PreviewColorResult): void {
    if (this.owner) return this.owner.recordColors(result);
    const old = this.lastColorResult;
    if (old && old.semantic === result.semantic && old.syntax === result.syntax &&
      old.syntaxUnavailable === result.syntaxUnavailable && old.reason === result.reason) return;
    this.lastColorResult = result;
    this.colorEmitter.fire();
  }
  private lastVisible = false;
  private emitVisibility(): void {
    const visible = this.visible;
    if (visible !== this.lastVisible) { this.lastVisible = visible; this.visibilityEmitter.fire(); }
  }
  private readonly clearGuard: PreviewClearGuard;
  private readonly ownership: PreviewOwnership;
  private readonly presentations = new Set<CodePreviewProvider>();
  private candidateSession = 0;
  private pickerCancellation?: vscode.CancellationTokenSource;
  private pendingCandidate?: PreviewCandidate;
  readonly onDidChangeVisibility = this.visibilityEmitter.event;

  get visible(): boolean {
    return !!this.view?.visible || [...this.presentations].some(view => view.visible);
  }

  get isLocked(): boolean {
    return this.locked;
  }

  constructor(
    private readonly analysis: AnalysisService,
    private readonly navigationHistory: NavigationHistoryExplorer,
    private readonly owner?: CodePreviewProvider,
    private readonly icons?: vscode.Uri,
  ) {
    this.shared = owner?.shared ?? { locked: false, definitionGeneration: 0, locationGeneration: 0 };
    this.clearGuard = owner?.clearGuard ?? new PreviewClearGuard();
    this.ownership = owner?.ownership ?? new PreviewOwnership();
    this.syntax = owner?.syntax ?? new PreviewTextMate();
    if (!owner) this.disposables.push(this.syntax);
    this.semanticTokens = owner?.semanticTokens ?? new Map();
    if (!owner) this.disposables.push(
      navigationHistory.onDidChangeAvailability(() => {
        for (const view of this.allPresentations()) view.updateArrows();
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.refreshColors();
      }),
    );
  }

  createPresentation(view: vscode.WebviewView): void {
    const presentation = new CodePreviewProvider(this.analysis, this.navigationHistory, this, this.icons);
    this.presentations.add(presentation);
    presentation.onDidChangeVisibility(() => this.emitVisibility());
    view.onDidDispose(() => {
      this.presentations.delete(presentation); presentation.dispose(); this.emitVisibility();
    });
    presentation.resolveWebviewView(view);
  }

  private allPresentations(): CodePreviewProvider[] { return [this, ...this.presentations]; }
  private async renderAll(): Promise<void> { await Promise.all(this.allPresentations().map(view => view.render())); }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: this.icons ? [this.icons] : [] };
    this.disposables.push(
      view.webview.onDidReceiveMessage((message: PreviewMessage) => {
        void this.receiveMessage(message).catch((error: unknown) => {
          reportViewActionError("Code Preview", error,
            vscode.l10n.t("C Insight Code Preview action failed: {error}", { error: String(error) }),
          );
        });
      }),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.view = undefined;
          this.rendered = undefined;
          this.emitVisibility();
        }
      }),
      view.onDidChangeVisibility(() => {
        if (view.visible && (!this.rendered || this.rendered.version !== this.rendered.document.version || this.rendered.visit !== this.state?.visit)) {
          void this.render();
        } else if (view.visible && this.rendered?.ready) {
          this.confirmPreview();
        }
        this.refreshColors();
        this.emitVisibility();
      }),
    );
    this.emitVisibility();
    void this.render();
  }

  async showLocation(
    location: LocationResult,
    mode: PreviewMode,
    title?: string,
    source: ExplicitPreviewSource = "selection",
    candidates?: PreviewCandidates,
    departure?: PreviewDeparture,
  ): Promise<void> {
    if (this.owner) return this.owner.showLocation(location, mode, title, source, candidates, departure);
    this.cancelDefinition();
    this.ownership.claimInteraction();
    await this.applyLocation(location, mode, title, source, candidates, departure);
  }

  async showContextLocation(
    location: LocationResult,
    mode: PreviewMode,
    title: string | undefined,
    contextGeneration: number,
    candidates?: PreviewCandidates,
  ): Promise<void> {
    if (
      this.locked ||
      !this.ownership.allowsContext(contextGeneration)
    ) {
      logger.debug("Preview", () => `skip=${this.locked ? "locked" : "stale-context"} generation=${contextGeneration}`);
      if (!this.locked) {
        runtimeDiagnostics.increment(
          "navigation.preview.staleContextSuppressed",
        );
      }
      return;
    }
    try {
      await this.applyLocation(location, mode, title, "context", candidates);
    } catch (error) {
      // Cursor-driven previews have no command UI to handle a rejected navigation.
      if (!(error instanceof SourceEncodingMismatch)) throw error;
    }
  }

  private async applyLocation(
    location: LocationResult,
    mode: PreviewMode,
    title: string | undefined,
    source: NavigationSource,
    candidates?: PreviewCandidates,
    departure?: PreviewDeparture,
  ): Promise<void> {
    this.pickerCancellation?.cancel();
    const generation = ++this.shared.locationGeneration;
    logger.debug("Preview", () => `source=${source} mode=${mode} generation=${generation} target=${logger.file(location.uri.fsPath)}:${location.range.start.line+1} definitions=${candidates?.definitions.length ?? 0} declarations=${candidates?.declarations?.length ?? 0}`);
    if (sourceProof(location.range) || (source === "interaction" && candidates)) {
      const document = await openSourceDocument(location.uri, location.range);
      if (generation !== this.shared.locationGeneration || (source === "context" && !this.acceptsContextUpdates)) {
        logger.debug("Preview", () => `discard=stale-location generation=${generation}`);
        return;
      }
      assertSourceLocation(document, location.range);
    }
    const next: PreviewState = {
      visit: this.state && sameDefinitionLocation(this.state.location, location)
        ? this.state.visit : {source, departure},
      location,
      mode,
      title: title ?? previewModeLabel(mode),
      candidates,
      session: candidates && (candidates === this.state?.candidates ? this.state.session : ++this.candidateSession),
    };
    this.state = next;
    // Even a metadata-only switch back to the visible target supersedes an in-flight render.
    for (const view of this.allPresentations()) view.renderGeneration++;
    await Promise.all(this.allPresentations().map(view => view.rendered && view.rendered.version === view.rendered.document.version &&
      sameDefinitionLocation(view.rendered.target, location) ? view.updateMetadata(next) : view.render()));
  }

  private confirmPreview(): void {
    const state = this.state;
    const rendered = this.rendered;
    if (!this.view?.visible || !state || !rendered || rendered.visit !== state.visit ||
      rendered.document.version !== rendered.version) return;
    const visit = state.visit;
    if (!visit.confirmed) {
      visit.confirmed = true;
      if (visit.source === "history") {
        if (visit.entryId !== undefined) this.navigationHistory.select(visit.entryId);
      } else {
        visit.entryId = this.navigationHistory.record(
          state.location, state.mode, state.title, visit.source, visit.departure,
        ).id;
      }
      visit.departure = undefined;
    }
    this.updateArrows();
  }

  private updateArrows(): void {
    if (!this.view?.visible || !this.rendered?.ready) return;
    void this.view.webview.postMessage({
      type: "previewHistory", back: this.navigationHistory.canBack, forward: this.navigationHistory.canForward,
    }).then(undefined, () => undefined);
  }

  private async updateMetadata(state: PreviewState): Promise<void> {
    if (!this.view) {
      return;
    }
    // A → pending B → A: reuse the still-visible document, including its scroll.
    if (this.rendered && this.rendered.visit !== state.visit) {
      this.rendered.visit = state.visit;
      if (this.rendered.ready) this.confirmPreview();
    }
    await this.view.webview.postMessage({
      type: "previewMetadata",
      header: this.headerFor(state),
    });
  }

  private headerFor(state: PreviewState): PreviewHeader {
    const row = state.candidates?.find(state.location);
    const header = previewHeader(row?.group === "workspace" ? vscode.l10n.t("Same name") : previewModeLabel(state.mode), state.title,
      vscode.workspace.asRelativePath(state.location.uri), state.location.uri.fsPath, state.location.range.start.line);
    if (row && state.candidates && state.session !== undefined) {
      header.candidates = {index: row.index, count: state.candidates.groups[row.group].length, session: state.session};
    }
    return header;
  }

  beginContextUpdate(generation: number, reclaim: boolean): void {
    if (reclaim && !this.locked) this.cancelDefinition();
    this.ownership.beginContext(generation, reclaim);
  }

  get acceptsContextUpdates(): boolean {
    return !this.locked && this.ownership.contextOwned;
  }

  clearContext(generation: number): void {
    const ownsContext = this.ownership.allowsContext(generation);
    if (
      this.locked ||
      !ownsContext ||
      this.clearGuard.shouldPreserve()
    ) {
      if (!this.locked && !ownsContext) {
        runtimeDiagnostics.increment(
          "navigation.preview.staleContextSuppressed",
        );
      }
      return;
    }
    this.clearState();
  }

  clear(): void {
    this.ownership.claimInteraction();
    if (this.locked || this.clearGuard.shouldPreserve()) {
      return;
    }
    this.clearState();
  }

  private clearState(): void {
    this.cancelDefinition();
    this.state = undefined;
    this.allPresentations().forEach(view => {
      view.renderGeneration++; view.rendered = undefined;
      if (view.view) view.view.webview.html = emptyHtml(this.analysis.setup);
    });
  }

  /** A later selection or history jump must win over a slow manual refresh. */
  beginManualRefresh(): () => boolean {
    this.cancelDefinition();
    this.ownership.claimInteraction();
    const generation = this.shared.locationGeneration;
    return () => generation === this.shared.locationGeneration;
  }

  refresh(): void {
    this.semanticTokens.clear();
    void this.renderAll();
  }

  configurationChanged(event: vscode.ConfigurationChangeEvent): void {
    if (PREVIEW_CONTENT_SETTINGS.some(key =>
      event.affectsConfiguration(`cInsight.codePreview.${key}`),
    )) {
      this.refresh();
    } else {
      this.refreshColors();
    }
  }

  refreshColors(): void {
    this.presentations.forEach(view => view.refreshColors());
    if (!this.visible || !this.view) return;
    void this.view.webview.postMessage({ type: "previewColors", css: this.colorStyle() })
      .then(undefined, () => undefined);
  }

  private colorStyle(): string {
    if (this.owner) return this.owner.colorStyle();
    const config = vscode.workspace.getConfiguration("cInsight.codePreview", this.state?.location.uri);
    const result = previewColorStyle(config.get("colorScheme", "theme"), config.get("tokenColors", {}));
    const warning = result.invalidTokens.join(", ");
    if (warning && warning !== this.colorWarning) {
      void vscode.window.showWarningMessage(vscode.l10n.t(
        "C Insight: Invalid Code Preview token colors for {tokens}. Use #RRGGBB; default colors are used instead.",
        { tokens: warning },
      ));
    }
    this.colorWarning = warning || undefined;
    return result.css;
  }

  preserveForEditorOpen(): void {
    this.clearGuard.arm();
  }

  handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
    this.presentations.forEach(view => view.handleDocumentChange(event));
    const document = event.document;
    if (!this.owner && event.contentChanges.length) this.navigationHistory.invalidateScroll(document.uri.toString());
    if (!this.owner && event.contentChanges.length && this.state?.candidates?.includesFile(document.uri.toString())) {
      this.invalidateCandidates(true);
    }
    const prefix = `${document.uri.toString()}\0`;
    for (const key of this.semanticTokens.keys()) {
      if (key.startsWith(prefix)) {
        this.semanticTokens.delete(key);
      }
    }
    for (const key of this.scrollStates.keys()) {
      if (key.startsWith(prefix)) {
        this.scrollStates.delete(key);
      }
    }
    if (
      !this.visible ||
      this.state?.location.uri.toString() !== document.uri.toString()
    ) {
      return;
    }
    if (
      this.rendered?.document.uri.toString() === document.uri.toString() &&
      event.contentChanges.length > 0 &&
      event.contentChanges.every(
        (change) => change.range.start.line > this.rendered!.endLine,
      )
    ) {
      return;
    }
    if (this.documentChangeTimer) {
      clearTimeout(this.documentChangeTimer);
    }
    this.documentChangeTimer = setTimeout(() => {
      this.documentChangeTimer = undefined;
      void this.render();
    }, 200);
  }

  /** Invalidate without re-running any queries or changing the displayed source. */
  invalidateCandidates(sourceChanged = false): void {
    const state = this.state;
    const list = state?.candidates;
    if (!state || !list) return;
    this.pickerCancellation?.cancel();
    if (!sourceChanged && !list.workspaceLoaded) return;
    if (this.pendingCandidate) {
      this.shared.locationGeneration++;
      this.pendingCandidate = undefined;
    }
    const current = list.find(state.location);
    const keep = current?.group === "workspace" && current.symbol;
    state.candidates = sourceChanged ? undefined : new PreviewCandidates(
      list.origin, list.definitions, list.declarations, keep ? [keep] : undefined, false,
    );
    state.session = state.candidates ? ++this.candidateSession : undefined;
    this.allPresentations().forEach(view => {
      if (view.rendered && sameDefinitionLocation(view.rendered.target, state.location)) void view.updateMetadata(state);
    });
  }

  sessionState(): PreviewSessionState | undefined {
    if (!this.state) {
      return undefined;
    }
    return {
      uri: this.state.location.uri.toString(),
      range: serializeRange(this.state.location.range),
      mode: this.state.mode,
      title: this.state.title,
      locked: this.locked,
    };
  }

  async restoreSession(state: PreviewSessionState | undefined): Promise<void> {
    if (!state) {
      return;
    }
    this.locked = state.locked;
    this.ownership.claimInteraction();
    await vscode.commands.executeCommand(
      "setContext",
      CONTEXT_KEYS.PREVIEW_LOCKED,
      this.locked,
    );
    const current = this.navigationHistory.current;
    const resume = current && sameDefinitionLocation(replayTarget(current), state);
    this.state = {
      visit: resume ? {source: "history", entryId: current.id} : {source: "selection"},
      location: {
        uri: vscode.Uri.parse(state.uri),
        range: new vscode.Range(
          state.range.start.line,
          state.range.start.character,
          state.range.end.line,
          state.range.end.character,
        ),
      },
      mode: state.mode,
      title: state.title,
    };
    await this.renderAll();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderGeneration += 1;
    this.colorRequest?.cancel();
    if (!this.owner || this.shared.definitionOwner === this) this.cancelDefinition();
    this.presentations.forEach(view => view.dispose()); this.presentations.clear();
    if (this.documentChangeTimer) {
      clearTimeout(this.documentChangeTimer);
    }
    this.disposables.forEach((item) => item.dispose());
    this.visibilityEmitter.dispose();
    this.colorEmitter.dispose();
    this.view = undefined;
  }

  updateSetup(): void {
    if (!this.state) void this.renderAll();
  }

  private async receiveMessage(message: PreviewMessage): Promise<void> {
    if (message.renderId !== undefined && message.renderId !== this.rendered?.renderId) return;
    switch (message.type) {
      case "setup":
        if (!this.state) await this.analysis.runSetupAction(message.action);
        break;
      case "candidatePrevious":
      case "candidateNext":
      case "candidateList":
        if (this.state?.session !== undefined && message.session === this.state.session) {
          await (this.owner ?? this).browseCandidates(message.type);
        }
        break;
      case "previewReady":
        this.refreshColors();
        if (this.rendered && message.renderId === this.rendered.renderId) {
          this.rendered.ready = true;
          this.confirmPreview();
        }
        break;
      case "previewDefinition": {
        if (this.analysis.needsSetup) { this.analysis.suggestSetup(); break; }
        const position = this.validPosition(message);
        if (position) {
          await this.followDefinition(position, this.readScrollState(message));
        }
        break;
      }
      case "openPosition": {
        const position = this.validPosition(message);
        if (position && this.rendered) {
          this.ownership.claimInteraction();
          this.cancelDefinition();
          this.clearGuard.arm();
          const document = this.rendered.document;
          const range = document.getWordRangeAtPosition(position) ?? new vscode.Range(position, position);
          await openEditor(document, position);
          if (!this.state || !sameDefinitionLocation(this.state.location, {uri: document.uri, range})) {
            this.navigationHistory.record({uri: document.uri, range}, "reference",
              document.getText(range) || vscode.workspace.asRelativePath(document.uri), "editor");
          }
        }
        break;
      }
      case "back":
        await (this.owner ?? this).moveHistory(-1);
        break;
      case "forward":
        await (this.owner ?? this).moveHistory(1);
        break;
      case "toggleLock":
        this.locked = !this.locked;
        await vscode.commands.executeCommand(
          "setContext",
          CONTEXT_KEYS.PREVIEW_LOCKED,
          this.locked,
        );
        await (this.owner ?? this).renderAll();
        break;
      case "openCurrent":
        if (this.state) {
          this.ownership.claimInteraction();
          const document = await openSourceDocument(this.state.location.uri, this.state.location.range);
          assertSourceLocation(document, this.state.location.range);
          this.clearGuard.arm();
          await openEditor(document, this.state.location.range.start);
        }
        break;
      case "copyFile":
        if (this.state) await vscode.env.clipboard.writeText(this.state.location.uri.fsPath);
        break;
      case "copyPath":
        if (this.state) {
          await vscode.env.clipboard.writeText(
            `${this.state.location.uri.fsPath}:${this.state.location.range.start.line + 1}`,
          );
        }
        break;
      case "copyCode":
        await this.copyCode(
          typeof message.selection === "string"
            ? message.selection
            : undefined,
        );
        break;
      case "loadMore":
        if (message.direction === "before" || message.direction === "after") {
          await this.loadMore(message.direction);
        }
        break;
      case "saveScroll":
        this.saveScrollState(message);
        break;
      case "previewInteraction":
        this.ownership.claimInteraction();
        break;
    }
  }

  private validPosition(message: PreviewMessage): vscode.Position | undefined {
    if (
      !this.rendered ||
      !Number.isInteger(message.line) ||
      !Number.isInteger(message.character)
    ) {
      return undefined;
    }
    const line = message.line as number;
    const character = message.character as number;
    if (
      line < this.rendered.startLine ||
      line > this.rendered.endLine ||
      character < 0
    ) {
      return undefined;
    }
    const text = this.rendered.document.lineAt(line).text;
    if (character > text.length) {
      return undefined;
    }
    return new vscode.Position(line, character);
  }

  async followDefinition(position: vscode.Position, scroll?: PreviewScrollState): Promise<void> {
    if (this.disposed || !this.rendered) {
      return;
    }
    this.ownership.claimInteraction();
    this.cancelDefinition();
    const generation = ++this.definitionGeneration;
    const cancellation = new vscode.CancellationTokenSource();
    this.definitionCancellation = cancellation;
    this.shared.definitionOwner = this;
    const sourceDocument = this.rendered.document;
    const visit = this.rendered.visit;
    if (this.state?.visit !== visit || this.rendered.version !== sourceDocument.version) return;
    const wordRange = sourceDocument.getWordRangeAtPosition(position);
    const word = wordRange ? sourceDocument.getText(wordRange) : "";
    const departure = visit.entryId === undefined ? undefined : {
      id: visit.entryId, range: serializeRange(wordRange ?? new vscode.Range(position, position)),
      title: word || this.state.title, scroll,
    };
    const origin = previewOrigin(sourceDocument.uri, position);
    try {
      const definitions = await this.analysis.definition(
        sourceDocument.uri,
        position,
        cancellation.token,
      );
      if (
        this.disposed ||
        sourceDocument.version !== origin.version ||
        generation !== this.definitionGeneration ||
        cancellation.token.isCancellationRequested ||
        definitions.length === 0
      ) {
        logger.debug("Preview", () => `follow generation=${generation} discard=${definitions.length ? "stale" : "no-definition"}`);
        return;
      }
      await this.showLocation(
        definitions[0],
        "definition",
        word || "Definition",
        "interaction",
        new PreviewCandidates(origin, definitions),
        departure,
      );
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        throw error;
      }
    } finally {
      if (this.definitionCancellation === cancellation) {
        this.definitionCancellation = undefined;
        this.shared.definitionOwner = undefined;
      }
      cancellation.dispose();
    }
  }

  private cancelDefinition(): void {
    this.shared.locationGeneration++;
    const root = this.owner ?? this;
    root.pickerCancellation?.cancel();
    root.pendingCandidate = undefined;
    this.definitionGeneration += 1;
    this.definitionCancellation?.cancel();
    this.definitionCancellation?.dispose();
    this.definitionCancellation = undefined;
    this.shared.definitionOwner = undefined;
  }

  private async browseCandidates(action: "candidatePrevious" | "candidateNext" | "candidateList"): Promise<void> {
    const state = this.state;
    let list = state?.candidates;
    if (!state || !list) return;
    const current = this.pendingCandidate ?? list.find(state.location);
    if (!current) return;
    this.ownership.claimInteraction();
    this.cancelDefinition();
    let row: PreviewCandidate;
    if (action === "candidateList") {
      const cancellation = this.pickerCancellation = new vscode.CancellationTokenSource();
      try {
        const initial = list;
        const load = initial.workspaceLoaded && initial.declarations ? undefined : async () => {
          const loaded = await supplementCandidates(this.analysis, initial, cancellation.token);
          if (cancellation.token.isCancellationRequested || this.state !== state) throw new vscode.CancellationError();
          if (loaded.find(state.location)) state.candidates = loaded;
          list = loaded;
          return loaded;
        };
        const choice = await pickCandidate(initial, state.location, cancellation.token, load);
        if (!choice || cancellation.token.isCancellationRequested || this.state !== state) return;
        row = choice.row;
        if (choice.open) {
          await vscode.commands.executeCommand(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION,
            {location: row.location}, VIEWS.PREVIEW, "open");
          return;
        }
        if (sameDefinitionLocation(row.location, state.location)) return;
      } finally {
        if (this.pickerCancellation === cancellation) this.pickerCancellation = undefined;
        cancellation.cancel();
        cancellation.dispose();
      }
    } else {
      row = list.step(current, action === "candidateNext" ? 1 : -1);
    }
    this.pendingCandidate = row;
    try {
      await this.applyLocation(row.location, row.group === "declaration" ? "declaration" : "definition",
        list.origin.name || state.title, "interaction", list);
    } finally {
      if (this.pendingCandidate === row) this.pendingCandidate = undefined;
    }
  }

  async moveHistory(delta: -1 | 1): Promise<void> {
    const entry = this.navigationHistory.adjacent(delta);
    if (entry) await this.showHistoryEntry(entry, delta);
  }

  async showHistoryEntry(entry: NavigationHistoryEntry, delta?: -1 | 1): Promise<void> {
    this.ownership.claimInteraction();
    this.cancelDefinition();
    const generation = this.shared.locationGeneration;
    let candidate: NavigationHistoryEntry | undefined = entry;
    let warned = false;
    while (candidate) {
      const location = this.navigationHistory.entryLocation(candidate);
      try {
        const document = await openSourceDocument(location.uri);
        if (generation !== this.shared.locationGeneration || this.disposed) return;
        if (location.range.start.line >= document.lineCount) throw new RangeError();
        location.range = document.validateRange(location.range);
      } catch {
        if (generation !== this.shared.locationGeneration || this.disposed) return;
        if (!warned) void vscode.window.showWarningMessage(vscode.l10n.t(
          "C Insight: Cannot preview {file}:{line}. Check that the file and line still exist.",
          {file: vscode.workspace.asRelativePath(location.uri), line: location.range.start.line + 1},
        ));
        warned = true;
        this.navigationHistory.markUnavailable(candidate);
        candidate = delta && this.navigationHistory.adjacent(delta, candidate.id);
        continue;
      }
      if (!this.navigationHistory.entry(candidate.id)) return;
      const {mode, title} = replayTarget(candidate);
      if (!isPreview(candidate)) {
        await this.applyLocation(location, mode, title, "selection");
      } else {
        this.state = {location, mode, title, visit: {source: "history", entryId: candidate.id}};
        await this.renderAll();
      }
      if (!this.visible) await vscode.commands.executeCommand(VIEWS.PREVIEW + ".focus", {preserveFocus: true});
      return;
    }
  }

  private async copyCode(selection?: string): Promise<void> {
    if (selection) {
      await vscode.env.clipboard.writeText(selection);
      return;
    }
    if (!this.rendered) {
      return;
    }
    const lines: string[] = [];
    for (
      let line = this.rendered.startLine;
      line <= this.rendered.endLine;
      line += 1
    ) {
      lines.push(this.rendered.document.lineAt(line).text);
    }
    await vscode.env.clipboard.writeText(lines.join("\n"));
  }

  private async render(): Promise<void> {
    const generation = ++this.renderGeneration;
    this.colorRequest?.cancel();
    if (!this.view?.visible) {
      return;
    }
    if (!this.state) {
      this.rendered = undefined;
      this.view.webview.html = emptyHtml(this.analysis.setup);
      return;
    }
    const { location, visit } = this.state;
    const trace = logger.trace("Preview", () => `render generation=${generation} target=${logger.file(location.uri.fsPath)}:${location.range.start.line+1}`);
    try {
      const document = await openSourceDocument(location.uri, location.range);
      const config = vscode.workspace.getConfiguration("cInsight.codePreview");
      const linesBefore = Math.max(
        0,
        Math.floor(config.get<number>("linesBefore", 6)),
      );
      const linesAfter = Math.max(
        0,
        Math.floor(config.get<number>("linesAfter", 8)),
      );
      const targetLine = location.range.start.line;
      const incrementalLoading = config.get<boolean>(
        "incrementalLoading",
        true,
      );
      const loadBatchLines = Math.max(
        1,
        Math.floor(config.get<number>("loadBatchLines", 50)),
      );
      const maximumLoadedLines = Math.max(
        1,
        Math.floor(config.get<number>("maximumLoadedLines", 1000)),
      );
      const initialRange = initialPreviewRange(
        targetLine,
        document.lineCount - 1,
        linesBefore,
        linesAfter,
        incrementalLoading ? loadBatchLines : 0,
        maximumLoadedLines,
      );
      let { startLine, endLine } = initialRange;
      const scrollKey = previewScrollKey(this.state);
      const savedScroll = !config.get<boolean>("restoreScrollPositions", true) ? undefined
        : visit.entryId !== undefined ? this.navigationHistory.entry(visit.entryId)?.scroll
          : this.scrollStates.get(scrollKey);
      const restoredRange = savedScroll && savedScroll.anchorLine < document.lineCount &&
        savedScroll.anchorLine >= savedScroll.startLine && savedScroll.anchorLine <= savedScroll.endLine &&
        savedScroll.anchorLine < savedScroll.startLine + maximumLoadedLines
        ? restorePreviewRange(
            savedScroll,
            document.lineCount - 1,
            maximumLoadedLines,
          )
        : undefined;
      if (restoredRange) {
        startLine = restoredRange.startLine;
        endLine = restoredRange.endLine;
      }
      const semanticHighlighting = config.get<boolean>(
        "semanticHighlighting",
        true,
      );
      const engine = this.analysis.analysisEngine;
      const version = document.version;
      const [result, syntax] = await Promise.all([
        semanticHighlighting ? this.semanticTokensFor(document, startLine, endLine) : "disabled" as const,
        engine === "builtin" ? this.syntax.highlight(document, startLine, endLine) : undefined,
      ]);
      if (generation !== this.renderGeneration || !this.view ||
        (engine === "builtin" && (document.version !== version || this.analysis.analysisEngine !== engine))) {
        trace?.("discard=stale-render");
        return;
      }
      const tokens = typeof result === "string" ? undefined : result;
      const usage = { semantic: false };
      this.rendered = { renderId: generation, visit, document, version: document.version, startLine, endLine, target: location };
      const lines = renderSourceLines(
        document,
        startLine,
        endLine,
        location.range,
        tokens,
        syntax,
        usage,
      );
      const nonce = randomBytes(16).toString("base64");
      this.view.webview.html = htmlDocument(
        this.headerFor(this.state),
        lines,
        nonce,
        {
          back: this.navigationHistory.canBack,
          forward: this.navigationHistory.canForward,
          locked: this.locked,
        },
        {
          enabled: incrementalLoading,
          renderId: generation,
          hasBefore: startLine > 0,
          hasAfter: endLine < document.lineCount - 1,
          startLine,
          endLine,
          totalLines: document.lineCount,
          scroll: restoredRange ? savedScroll : undefined,
          initialAnchorLine: restoredRange
            ? undefined
            : Math.max(startLine, targetLine - linesBefore),
        },
        this.colorStyle(),
        this.icons && { source: this.view.webview.cspSource, uri: this.view.webview.asWebviewUri(vscode.Uri.joinPath(this.icons,"codicon.css")).toString() },
      );
      trace?.(() => `lines=${startLine+1}-${endLine+1} scrollRestored=${!!restoredRange} semantic=${usage.semantic} syntax=${!!syntax}`);
      // Record the main preview only. Scrolling into a blank/comment-only
      // batch must not replace the result for the target preview.
      if (this.view.visible && !this.disposed && document.version === version && this.analysis.analysisEngine === engine &&
          this.state && sameDefinitionLocation(this.state.location, location)) {
        this.recordColors({
          semantic: usage.semantic, syntax: !!syntax, syntaxUnavailable: engine === "builtin" && !syntax,
          reason: usage.semantic ? undefined : typeof result === "string" ? result : tokens?.size ? "noMatch" : "empty",
        });
      }
    } catch (error) {
      if (generation !== this.renderGeneration || !this.view) return;
      this.rendered = undefined;
      this.view.webview.html = errorHtml(String(error));
    }
  }

  private async loadMore(direction: PreviewLoadDirection): Promise<void> {
    if (this.loadingMore || !this.view || !this.rendered || !this.state) {
      return;
    }
    const config = vscode.workspace.getConfiguration("cInsight.codePreview");
    if (!config.get<boolean>("incrementalLoading", true)) {
      return;
    }
    const rendered = this.rendered;
    const expansion = expandPreviewRange(
      rendered,
      direction,
      config.get<number>("loadBatchLines", 50),
      config.get<number>("maximumLoadedLines", 1000),
      rendered.document.lineCount - 1,
    );
    if (!expansion) {
      await this.view.webview.postMessage({
        type: "incrementalLines",
        direction,
        html: "",
        startLine: rendered.startLine,
        endLine: rendered.endLine,
        hasBefore: rendered.startLine > 0,
        hasAfter: rendered.endLine < rendered.document.lineCount - 1,
        totalLines: rendered.document.lineCount,
      });
      return;
    }
    this.loadingMore = true;
    try {
      const semanticHighlighting = config.get<boolean>(
        "semanticHighlighting",
        true,
      );
      const engine = this.analysis.analysisEngine;
      const generation = this.renderGeneration;
      const version = rendered.document.version;
      const [tokens, syntax] = await Promise.all([
        semanticHighlighting ? this.semanticTokensFor(rendered.document, expansion.addedStartLine, expansion.addedEndLine) : undefined,
        engine === "builtin" ? this.syntax.highlight(rendered.document, expansion.addedStartLine, expansion.addedEndLine) : undefined,
      ]);
      if (
        this.rendered !== rendered ||
        !this.view ||
        this.state.location.uri.toString() !==
          rendered.document.uri.toString()
      ) {
        return;
      }
      const current = this.renderGeneration === generation && rendered.document.version === version &&
        this.analysis.analysisEngine === engine;
      const html = renderSourceLines(
        rendered.document,
        expansion.addedStartLine,
        expansion.addedEndLine,
        this.state.location.range,
        current && typeof tokens !== "string" ? tokens : undefined,
        current ? syntax : undefined,
      );
      rendered.startLine = expansion.startLine;
      rendered.endLine = expansion.endLine;
      await this.view.webview.postMessage({
        type: "incrementalLines",
        direction,
        html,
        startLine: expansion.startLine,
        endLine: expansion.endLine,
        hasBefore: expansion.startLine > 0,
        hasAfter: expansion.endLine < rendered.document.lineCount - 1,
        totalLines: rendered.document.lineCount,
      });
    } catch (error) {
      await this.view?.webview.postMessage({
        type: "incrementalLines",
        direction,
        error: String(error),
        startLine: rendered.startLine,
        endLine: rendered.endLine,
        hasBefore: rendered.startLine > 0,
        hasAfter: rendered.endLine < rendered.document.lineCount - 1,
        totalLines: rendered.document.lineCount,
      });
    } finally {
      this.loadingMore = false;
    }
  }

  private async semanticTokensFor(
    document: vscode.TextDocument,
    startLine: number,
    endLine: number,
  ): Promise<Map<number, SemanticTokenSpan[]> | SemanticFailure> {
    if (this.analysis.awaitingEngine) return "unavailable";
    if (this.analysis.analysisEngine === "builtin") {
      const colors = this.analysis.builtinColors;
      if (!colors) return "unavailable";
      const range = new vscode.Range(document.lineAt(startLine).range.start, document.lineAt(endLine).range.end);
      const timeout = vscode.workspace.getConfiguration("cInsight.codePreview").get<number>("semanticTokenTimeout", 1_500);
      const request = this.colorRequest = new vscode.CancellationTokenSource();
      try {
        const data = await settleWithin(colors.tokens(document, range, request.token), builtinPreviewTimeout(timeout));
        if (!data) return this.analysis.sourceIndexStatus?.available === false ? "notReady" : "unavailable";
        try { return decodeSemanticTokens(data, builtinLegend, startLine, endLine); }
        catch { return "decode"; }
      } catch (error) {
        return error instanceof SemanticTimeout ? "timeout" : "failed";
      } finally {
        if (this.colorRequest === request) this.colorRequest = undefined;
        request.cancel();
        request.dispose();
      }
    }
    const key = `${document.uri.toString()}\0${document.version}`;
    let entry = this.semanticTokens.get(key);
    logger.debug("Preview", () => `semanticTokenCache=${entry ? "hit" : "miss"}`);
    if (entry) {
      this.semanticTokens.delete(key);
      this.semanticTokens.set(key, entry);
    } else {
      const promise = requestSemanticTokens(
        document,
        this.analysis.analysisEngine === "microsoft",
      );
      const created: SemanticTokenCacheEntry = { promise };
      entry = created;
      this.semanticTokens.set(key, created);
      void promise.then((result) => {
        if (this.semanticTokens.get(key) !== created) {
          return;
        }
        created.byteLength = typeof result === "string" ? 0 : result.data.byteLength;
        this.trimSemanticTokenCache();
      });
    }
    this.trimSemanticTokenCache();
    const result = await entry.promise;
    if (typeof result === "string") return result;
    try {
      return decodeSemanticTokens(result.data, result.legend, startLine, endLine);
    } catch {
      if (this.analysis.analysisEngine === "microsoft") {
        runtimeDiagnostics.increment("microsoft.preview.semanticTokens.postProcessingFailed");
        runtimeDiagnostics.increment("microsoft.preview.lexicalFallback");
      }
      return "decode";
    }
  }

  private trimSemanticTokenCache(): void {
    const maximumEntries = vscode.workspace
      .getConfiguration("cInsight.codePreview")
      .get<number>("semanticTokenCacheSize", 32);
    const maximumBytes =
      vscode.workspace
        .getConfiguration("cInsight.codePreview")
        .get<number>("semanticTokenCacheMaximumMegabytes", 16) *
      1024 *
      1024;
    let totalBytes = [...this.semanticTokens.values()].reduce(
      (total, entry) => total + (entry.byteLength ?? 0),
      0,
    );
    while (
      this.semanticTokens.size > maximumEntries ||
      (totalBytes > maximumBytes && this.semanticTokens.size > 0)
    ) {
      const oldest = this.semanticTokens.keys().next().value as
        | string
        | undefined;
      if (oldest === undefined) {
        break;
      }
      totalBytes -= this.semanticTokens.get(oldest)?.byteLength ?? 0;
      this.semanticTokens.delete(oldest);
    }
  }

  private readScrollState(message: PreviewMessage): PreviewScrollState | undefined {
    if (
      !this.state ||
      !this.rendered ||
      this.rendered.visit !== this.state.visit ||
      this.rendered.version !== this.rendered.document.version ||
      !Number.isInteger(message.anchorLine) ||
      typeof message.anchorOffset !== "number" ||
      !Number.isFinite(message.anchorOffset) ||
      typeof message.scrollLeft !== "number" ||
      !Number.isFinite(message.scrollLeft)
    ) {
      return;
    }
    const anchorLine = message.anchorLine as number;
    if (
      anchorLine < this.rendered.startLine ||
      anchorLine > this.rendered.endLine
    ) {
      return;
    }
    return {
      startLine: this.rendered.startLine,
      endLine: this.rendered.endLine,
      anchorLine,
      anchorOffset: Math.max(0, message.anchorOffset),
      scrollLeft: Math.max(0, message.scrollLeft),
    };
  }

  private saveScrollState(message: PreviewMessage): void {
    const scroll = this.readScrollState(message);
    if (!this.state || !scroll) return;
    const id = this.state.visit.entryId;
    if (id !== undefined) this.navigationHistory.saveScroll(id, scroll);
    const key = previewScrollKey(this.state);
    this.scrollStates.delete(key);
    this.scrollStates.set(key, scroll);
    const maximum = vscode.workspace
      .getConfiguration("cInsight.codePreview")
      .get<number>("maximumScrollPositions", 100);
    while (this.scrollStates.size > maximum) {
      const oldest = this.scrollStates.keys().next().value as
        | string
        | undefined;
      if (oldest === undefined) {
        break;
      }
      this.scrollStates.delete(oldest);
    }
  }
}

function previewScrollKey(state: PreviewState): string {
  const { range } = state.location;
  return [
    state.location.uri.toString(),
    state.mode,
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character,
  ].join("\0");
}

function renderSourceLines(
  document: vscode.TextDocument,
  startLine: number,
  endLine: number,
  targetRange: vscode.Range,
  tokens?: ReadonlyMap<number, readonly SemanticTokenSpan[]>,
  syntax?: readonly (readonly SyntaxSpan[])[],
  usage?: { semantic: boolean },
): string {
  const lines: string[] = [];
  const targetLine = targetRange.start.line;
  for (let line = startLine; line <= endLine; line += 1) {
    const source = document.lineAt(line).text;
    lines.push(
      `<div class="line${line === targetLine ? " target" : ""}" data-line="${line}">` +
        `<span class="number">${line + 1}</span>` +
        `<code data-line="${line}">${highlightPreviewLine(source, line, targetRange, tokens?.get(line), syntax?.[line - startLine], usage)}</code>` +
        "</div>",
    );
  }
  return lines.join("");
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

function highlightPreviewLine(
  source: string,
  line: number,
  range: vscode.Range,
  semanticTokens?: readonly SemanticTokenSpan[],
  syntax?: readonly SyntaxSpan[],
  usage?: { semantic: boolean },
): string {
  if (syntax) {
    const targetStart = line === range.start.line ? range.start.character : 0;
    const targetEnd = line === range.end.line ? range.end.character : source.length;
    const marked = line >= range.start.line && line <= range.end.line;
    return renderSyntaxLine(source, syntax, marked ? targetStart : 0, marked ? targetEnd : 0, semanticTokens, false, usage);
  }
  if (semanticTokens) {
    const target =
      line >= range.start.line && line <= range.end.line
        ? {
            start: line === range.start.line ? range.start.character : 0,
            end:
              line === range.end.line ? range.end.character : source.length,
          }
        : undefined;
    return highlightSemanticLine(source, semanticTokens, target, usage);
  }
  if (line < range.start.line || line > range.end.line) {
    return highlightCppLine(source);
  }
  const start = line === range.start.line ? range.start.character : 0;
  const end = line === range.end.line ? range.end.character : source.length;
  return highlightTarget(source, start, end);
}

async function requestSemanticTokens(
  document: vscode.TextDocument,
  microsoft: boolean,
): Promise<SemanticTokenDocument | SemanticFailure> {
  if (microsoft) runtimeDiagnostics.increment("microsoft.preview.semanticTokens.queries");
  try {
    const request = Promise.all([
      vscode.commands.executeCommand<vscode.SemanticTokensLegend | undefined>(
        "vscode.provideDocumentSemanticTokensLegend",
        document.uri,
      ),
      vscode.commands.executeCommand<vscode.SemanticTokens | undefined>(
        "vscode.provideDocumentSemanticTokens",
        document.uri,
      ),
    ]);
    const timeout = vscode.workspace
      .getConfiguration("cInsight.codePreview")
      .get<number>("semanticTokenTimeout", 1_500);
    const [legend, tokens] = await settleWithin(request, timeout);
    if (!legend || !tokens) {
      if (microsoft) {
        runtimeDiagnostics.increment("microsoft.preview.semanticTokens.empty");
        runtimeDiagnostics.increment("microsoft.preview.lexicalFallback");
      }
      return "empty";
    }
    if (microsoft) runtimeDiagnostics.increment("microsoft.preview.semanticTokens.completed");
    return { data: tokens.data, legend };
  } catch (error) {
    if (microsoft) {
      runtimeDiagnostics.increment(
        `microsoft.preview.semanticTokens.${String(error).includes("timed out") ? "timeout" : "failed"}`,
      );
      runtimeDiagnostics.increment("microsoft.preview.lexicalFallback");
    }
    return error instanceof SemanticTimeout ? "timeout" : "failed";
  }
}

async function settleWithin<T>(request: PromiseLike<T>, timeout: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve(request),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new SemanticTimeout(`Semantic tokens timed out after ${timeout} ms`)),
          timeout,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function openEditor(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<void> {
  await showEditorLocation(document, new vscode.Range(position, position));
}

function previewModeLabel(mode: PreviewMode): string {
  switch (mode) {
    case "definition":
      return vscode.l10n.t("Definition");
    case "declaration":
      return vscode.l10n.t("Declaration");
    case "reference":
      return vscode.l10n.t("Reference");
    case "caller":
      return vscode.l10n.t("Caller");
    case "callee-definition":
      return vscode.l10n.t("Callee Definition");
    case "callee-call-site":
      return vscode.l10n.t("Callee Call Site");
  }
}

function emptyHtml(setup: AnalysisService["setup"]): string {
  if (setup) {
    const nonce = randomBytes(16).toString("base64");
    return `<!doctype html><html><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
      <style nonce="${nonce}">button{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:none;padding:5px 9px;margin:0 6px 6px 0;cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}</style>
      </head><body><p>${escapeHtml(setup.message)}</p>
      ${setup.actions.map(({command, label}) => `<button data-action="${escapeHtml(command)}">${escapeHtml(label)}</button>`).join("")}
      <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        for (const button of document.querySelectorAll('button')) {
          button.onclick = () => vscode.postMessage({type:'setup', action:button.dataset.action});
        }
      </script></body></html>`;
  }
  return staticHtml(
    vscode.l10n.t("Code Preview"),
    "",
    `<p class="empty">${escapeHtml(vscode.l10n.t("Move the cursor to a symbol or select a code location."))}</p>`,
  );
}

function errorHtml(error: string): string {
  return staticHtml(
    vscode.l10n.t("Code Preview"),
    "",
    `<p class="error">${escapeHtml(error)}</p>`,
  );
}

function staticHtml(title: string, location: string, body: string): string {
  return htmlDocument(
    previewHeader(title, "", location),
    body,
    "",
    {
      back: false,
      forward: false,
      locked: false,
    },
    {
      enabled: false,
      hasBefore: false,
      hasAfter: false,
      startLine: 0,
      endLine: 0,
      totalLines: 0,
    },
  );
}

function htmlDocument(
  header: PreviewHeader,
  body: string,
  nonce: string,
  controls: { back: boolean; forward: boolean; locked: boolean },
  incremental: {
    renderId?: number;
    enabled: boolean;
    hasBefore: boolean;
    hasAfter: boolean;
    startLine: number;
    endLine: number;
    totalLines: number;
    scroll?: PreviewScrollState;
    initialAnchorLine?: number;
  },
  colorStyle: string = previewColorStyle("theme", {}).css,
  icons?: {source: string; uri: string},
): string {
  const scriptPolicy = nonce ? ` script-src 'nonce-${nonce}';` : "";
  const text = {
    previousCandidate: escapeHtml(vscode.l10n.t("Previous candidate in this group")),
    nextCandidate: escapeHtml(vscode.l10n.t("Next candidate in this group")),
    candidateList: escapeHtml(vscode.l10n.t("Choose a definition, declaration or same-name symbol")),
    back: escapeHtml(vscode.l10n.t("Back")),
    forward: escapeHtml(vscode.l10n.t("Forward")),
    lock: escapeHtml(vscode.l10n.t("Lock preview")),
    unlock: escapeHtml(vscode.l10n.t("Unlock preview")),
    copyCode: escapeHtml(vscode.l10n.t("Copy selected text or preview code")),
    copyPath: escapeHtml(vscode.l10n.t("Copy file path and line")),
    copy: escapeHtml(vscode.l10n.t("Copy")),
    copyFile: escapeHtml(vscode.l10n.t("Copy file path")),
    open: escapeHtml(vscode.l10n.t("Open current preview in editor")),
  };
  const scriptText = JSON.stringify({
    completeFile: vscode.l10n.t("Complete file"),
    startOfFile: vscode.l10n.t("Start of file"),
    endOfFile: vscode.l10n.t("End of file"),
    scrollForMore: vscode.l10n.t("Scroll for more context"),
    lines: vscode.l10n.t("Lines"),
    loadingEarlier: vscode.l10n.t("Loading earlier source lines…"),
    loadingLater: vscode.l10n.t("Loading later source lines…"),
    sourceLoadingFailed: vscode.l10n.t("Source loading failed: "),
    loadingFailed: vscode.l10n.t("Loading failed"),
  }).replaceAll("<", "\\u003c");
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${icons?.source ?? ""}; font-src ${icons?.source ?? "'none'"};${scriptPolicy}">
  ${icons ? `<link rel="stylesheet" href="${escapeHtml(icons.uri)}">` : ""}
  <style>
    html, body { height: 100%; }
    body {
      box-sizing: border-box; display: flex; flex-direction: column;
      overflow: hidden; margin: 0; padding: 0 8px;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-sideBar-background);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      font-weight: var(--vscode-font-weight);
    }
    /* Cover the body's gutters too: the entire row must pause combined-pane hover. */
    .header { box-sizing: border-box; flex: none; height: calc(1.5em + 16px); margin-inline: -8px; padding: 0 8px; container-type: inline-size; }
    .heading { display: flex; height: 100%; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
    .title {
      display: flex; align-items: center; min-width: 0; flex: 1; overflow: hidden;
      white-space: nowrap; gap: 4px;
    }
    .preview-kind { flex: 0 1 auto; max-width: 40%; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .title:has(.candidates:not([hidden])) { flex: 1 1 auto; min-width: min(85px, 60%); }
    .candidates { display: inline-flex; align-items: center; flex: none; font-variant-numeric: tabular-nums; }
    .candidates button { white-space: nowrap; padding: 2px 4px; }
    .candidate-step { font-weight: 600; }
    .symbol-part { display: flex; min-width: 0; flex: 0 1 auto; max-width: 40%; gap: 4px; }
    .preview-symbol { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .separator { flex: none; color: var(--vscode-descriptionForeground); }
    .controls { display: flex; flex: 0 1 auto; min-width: 0; max-width: 60%; height: 100%; align-items: center; gap: 2px; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; scrollbar-color: var(--vscode-scrollbarSlider-background) transparent; }
    .controls button { flex: none; white-space: nowrap; min-width: 22px; height: 22px; padding: 3px; }
    button {
      font: inherit;
      border: 0; padding: 2px 5px; color: var(--vscode-foreground);
      background: transparent; border-radius: 3px; cursor: pointer;
    }
    button:hover { background: var(--vscode-toolbar-hoverBackground); }
    button:focus-visible, .title:focus-visible, .preview-status:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    button:disabled { opacity: .35; cursor: default; }
    #copy-menu { position: fixed; z-index: 10; max-width: calc(100vw - 8px); max-height: calc(100vh - 34px); overflow: auto; padding: 4px; box-sizing: border-box; background: var(--vscode-menu-background,var(--vscode-editor-background)); border: 1px solid var(--vscode-menu-border,var(--vscode-contrastBorder,transparent)); box-shadow: 0 2px 8px var(--vscode-widget-shadow); }
    #copy-menu button { display: block; width: 100%; color: var(--vscode-menu-foreground); text-align: left; padding: 4px 8px; }
    #copy-menu button:hover, #copy-menu button:focus-visible { background: var(--vscode-menu-selectionBackground); color: var(--vscode-menu-selectionForeground); }
    #copy-toggle { display: inline-flex; align-items: center; padding: 2px; }
    .location {
      display: flex; flex: 0 1 auto; min-width: 0; color: var(--vscode-descriptionForeground);
    }
    .location::before { content: '·'; margin-right: 4px; flex: none; }
    .preview-file { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .preview-line { flex: none; }
    @container (max-width: 420px) { .symbol-part { display: none; } }
    @container (max-width: 260px) { .preview-kind, .location::before { display: none; } }
    @container (max-width: 320px) {
      .title:has(.candidates:not([hidden])) .preview-kind { display: none; }
      .candidates button { padding-inline: 2px; }
    }
    @container (max-width: 215px) {
      .title:has(.candidates:not([hidden])) { flex: none; min-width: 0; }
      .title:has(.candidates:not([hidden])) .location { display: none; }
    }
    [hidden] { display: none !important; }
    .code {
      box-sizing: border-box; flex: 1 1 auto; min-height: 0;
      width: 100%; max-width: 100%; overflow: auto; padding: 4px 0;
      overflow-anchor: none;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      color: var(--ci-preview-foreground);
      background: var(--ci-preview-background);
    }
    .code.initializing { visibility: hidden; }
    .line {
      display: flex; width: max-content; min-width: 100%;
      min-height: 1.45em; white-space: pre; cursor: text;
    }
    .line.target {
      background: var(--ci-preview-lineHighlight);
      border-left: 2px solid var(--ci-preview-focusBorder);
    }
    .number {
      flex: 0 0 3.5em; padding-right: 1em; text-align: right;
      color: var(--ci-preview-lineNumber); user-select: none;
    }
    .code .line > code {
      flex: none; width: max-content; margin: 0; padding: 0;
      font: inherit;
      color: var(--ci-preview-foreground); background: transparent;
      border: 0; border-radius: 0; box-shadow: none; outline: none;
    }
    .target-symbol {
      color: inherit;
      background: var(--ci-preview-matchBackground);
      outline: 1px solid var(--ci-preview-matchBorder);
    }
    .sem-parameter {
      font-style: italic;
    }
    .sem-navigable { cursor: pointer; }
    .sem-mod-deprecated { text-decoration: line-through; }
    .sem-mod-readonly { font-style: italic; }
    .preview-status { display: inline-flex; align-items: center; flex: none; gap: 3px; max-width: 6em; color: var(--vscode-descriptionForeground); white-space: nowrap; }
    .status-symbol { display: inline-block; padding: 3px; color: var(--vscode-foreground); }
    .preview-status.error .status-symbol { color: inherit; }
    .status-label { overflow: hidden; text-overflow: ellipsis; font-size: .9em; }
    .preview-status.error { color: var(--vscode-errorForeground); }
    .preview-status.loading .status-symbol { animation: preview-spin 1s linear infinite; }
    .vscode-reduce-motion .preview-status.loading .status-symbol { animation: none; }
    @keyframes preview-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .preview-status.loading .status-symbol { animation: none; } }
    .sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .empty, .error { color: var(--vscode-descriptionForeground); }
  </style>
  <style id="preview-colors">${colorStyle}</style>
</head>
<body>
  <div class="header" data-ci-hover-pause>
    <div class="heading">
      <div class="title" tabindex="0" role="group" title="${escapeHtml(header.tooltip)}" aria-label="${escapeHtml(header.tooltip)}">
        <span class="preview-kind">${escapeHtml(header.kind)}</span>
        <span class="candidates" data-session="${header.candidates?.session ?? ""}"${header.candidates ? "" : " hidden"}>
          <button class="candidate-step" data-action="candidatePrevious" title="${text.previousCandidate}" aria-label="${text.previousCandidate}"${(header.candidates?.count ?? 0) > 1 ? "" : " hidden"}>‹</button>
          <button class="candidate-list" data-action="candidateList" title="${text.candidateList}">${header.candidates ? (header.candidates.index + 1) + "/" + header.candidates.count + " ▾" : ""}</button>
          <button class="candidate-step" data-action="candidateNext" title="${text.nextCandidate}" aria-label="${text.nextCandidate}"${(header.candidates?.count ?? 0) > 1 ? "" : " hidden"}>›</button>
        </span>
        <span class="symbol-part"${header.symbol ? "" : " hidden"}><span class="separator" aria-hidden="true">·</span><span class="preview-symbol">${escapeHtml(header.symbol)}</span></span>
        <span class="location"${header.fileName ? "" : " hidden"}><span class="preview-file">${escapeHtml(header.fileName)}</span><span class="preview-line">${escapeHtml(header.line)}</span></span>
      </div>
      <div class="controls">
        <button data-action="back" class="codicon codicon-arrow-left" title="${text.back}" aria-label="${text.back}"${controls.back ? "" : " disabled"}></button>
        <button data-action="forward" class="codicon codicon-arrow-right" title="${text.forward}" aria-label="${text.forward}"${controls.forward ? "" : " disabled"}></button>
        <button data-action="toggleLock" title="${controls.locked ? text.unlock : text.lock}" aria-label="${controls.locked ? text.unlock : text.lock}" aria-pressed="${controls.locked}" class="codicon codicon-${controls.locked ? "pinned" : "pin"}"></button>
        <button id="copy-toggle" title="${text.copy}" aria-label="${text.copy}" aria-haspopup="menu" aria-expanded="false" aria-controls="copy-menu"><span class="codicon codicon-copy"></span>▾</button>
        <button data-action="openCurrent" class="codicon codicon-link-external" title="${text.open}" aria-label="${text.open}"></button>
      </div>
      <span class="preview-status" role="img" tabindex="0"${nonce ? "" : " hidden"}><span class="status-symbol codicon codicon-info" aria-hidden="true"></span><span class="status-label" aria-hidden="true" hidden></span></span>
    </div>
  </div>
  <div id="copy-menu" role="menu" aria-label="${text.copy}" data-ci-hover-pause hidden>
    <button role="menuitem" data-action="copyCode">${text.copyCode}</button>
    <button role="menuitem" data-action="copyFile">${text.copyFile}</button>
    <button role="menuitem" data-action="copyPath">${text.copyPath}</button>
  </div>
  <div class="code${nonce ? " initializing" : ""}">${body}</div>
  <div id="preview-announcement" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
  ${nonce ? `<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const renderId = ${incremental.renderId ?? 0};
    const text = ${scriptText};
    ${PREVIEW_HEADER_CLIENT}
    let clickTimer;
    let loadingMore = false;
    let pendingDirection;
    let pendingWheelDelta = 0;
    let interactionClaimed = false;
    let hasBefore = ${incremental.hasBefore};
    let hasAfter = ${incremental.hasAfter};
    let startLine = ${incremental.startLine};
    let endLine = ${incremental.endLine};
    const totalLines = ${incremental.totalLines};
    const restoredScroll = ${JSON.stringify(incremental.scroll ?? null)};
    const initialAnchorLine = ${JSON.stringify(incremental.initialAnchorLine ?? null)};
    const incrementalLoading = ${incremental.enabled};
    const codeContainer = document.querySelector('.code');
    function claimInteraction() {
      if (interactionClaimed) return;
      interactionClaimed = true;
      vscode.postMessage({ type: 'previewInteraction' });
    }
    function updateLoadStatus(message, error = false) {
      if (message) {
        updatePreviewStatus(message, error, loadingMore && !error);
        return;
      }
      const boundary =
        !hasBefore && !hasAfter
          ? text.completeFile
          : !hasBefore
            ? text.startOfFile
            : !hasAfter
              ? text.endOfFile
              : text.scrollForMore;
      const summary =
        text.lines + ' ' + (startLine + 1) + '–' + (endLine + 1) +
        ' / ' + totalLines + ' · ' + boundary;
      updatePreviewStatus(summary);
    }
    function requestMore(direction) {
      if (!incrementalLoading) return false;
      if (direction === 'before' ? !hasBefore : !hasAfter) return false;
      if (loadingMore) {
        pendingDirection = direction;
        return true;
      }
      loadingMore = true;
      updateLoadStatus(
        direction === 'before'
          ? text.loadingEarlier
          : text.loadingLater
      );
      vscode.postMessage({ type: 'loadMore', direction });
      return true;
    }
    function requestAtScrollEdge(direction) {
      if (!codeContainer) return;
      const threshold = Math.max(80, codeContainer.clientHeight);
      if (direction === 'before' && codeContainer.scrollTop <= threshold) {
        requestMore('before');
      } else if (
        direction === 'after' &&
        codeContainer.scrollTop + codeContainer.clientHeight >=
          codeContainer.scrollHeight - threshold
      ) {
        requestMore('after');
      }
    }
    function normalizedWheelDelta(event) {
      if (!codeContainer) return 0;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        return event.deltaY * codeContainer.clientHeight;
      }
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        const firstLine = codeContainer.querySelector('.line');
        const lineHeight = firstLine?.getBoundingClientRect().height || 16;
        return event.deltaY * lineHeight;
      }
      return event.deltaY;
    }
    function canScroll(direction) {
      if (!codeContainer) return false;
      const maximum = Math.max(
        0,
        codeContainer.scrollHeight - codeContainer.clientHeight
      );
      return direction === 'before'
        ? codeContainer.scrollTop > 0.5
        : codeContainer.scrollTop < maximum - 0.5;
    }
    function rememberWheelDelta(delta) {
      if (!codeContainer || delta === 0) return;
      if (
        pendingWheelDelta !== 0 &&
        Math.sign(pendingWheelDelta) !== Math.sign(delta)
      ) {
        pendingWheelDelta = delta;
      } else {
        pendingWheelDelta += delta;
      }
      const limit = Math.max(1, codeContainer.clientHeight);
      pendingWheelDelta = Math.max(-limit, Math.min(limit, pendingWheelDelta));
    }
    function takeWheelDelta(direction) {
      const matches = direction === 'before'
        ? pendingWheelDelta < 0
        : pendingWheelDelta > 0;
      if (!matches) return 0;
      const delta = pendingWheelDelta;
      pendingWheelDelta = 0;
      return delta;
    }
    let scrollSaveTimer;
    function scrollPosition() {
      if (!codeContainer) return;
      const lines = codeContainer.querySelectorAll('.line[data-line]');
      const firstTop = lines[0]?.offsetTop ?? 0;
      let anchor = lines[0];
      for (const line of lines) {
        if (line.offsetTop - firstTop + line.offsetHeight > codeContainer.scrollTop) {
          anchor = line;
          break;
        }
      }
      if (!anchor) return;
      return {
        anchorLine: Number(anchor.dataset.line),
        anchorOffset: Math.max(0, codeContainer.scrollTop - (anchor.offsetTop - firstTop)),
        scrollLeft: codeContainer.scrollLeft
      };
    }
    function saveScroll() {
      vscode.postMessage({ type: 'saveScroll', renderId, ...scrollPosition() });
    }
    function scheduleScrollSave() {
      clearTimeout(scrollSaveTimer);
      scrollSaveTimer = setTimeout(saveScroll, 150);
    }
    let lastScrollTop = codeContainer?.scrollTop ?? 0;
    codeContainer?.addEventListener('scroll', () => {
      const currentScrollTop = codeContainer.scrollTop;
      const direction =
        currentScrollTop < lastScrollTop - 0.5
          ? 'before'
          : currentScrollTop > lastScrollTop + 0.5
            ? 'after'
            : undefined;
      lastScrollTop = currentScrollTop;
      if (direction) requestAtScrollEdge(direction);
      scheduleScrollSave();
    });
    codeContainer?.addEventListener(
      'wheel',
      event => {
        const delta = normalizedWheelDelta(event);
        if (delta === 0) return;
        claimInteraction();
        if (!incrementalLoading) return;
        const direction = delta < 0 ? 'before' : 'after';
        const hasMore = direction === 'before' ? hasBefore : hasAfter;
        if (canScroll(direction) || !hasMore) return;
        event.preventDefault();
        rememberWheelDelta(delta);
        requestMore(direction);
      },
      { passive: false }
    );
    codeContainer?.addEventListener('pointerdown', claimInteraction);
    window.addEventListener('message', event => {
      const message = event.data;
      if (!message) return;
      if (message.type === 'previewColors') {
        const style = document.getElementById('preview-colors');
        if (style && typeof message.css === 'string') style.textContent = message.css;
        return;
      }
      if (message.type === 'previewHistory') {
        document.querySelector('[data-action="back"]').disabled = !message.back;
        document.querySelector('[data-action="forward"]').disabled = !message.forward;
        return;
      }
      if (message.type === 'previewMetadata') {
        updatePreviewHeader(message.header);
        return;
      }
      if (message.type !== 'incrementalLines' || !codeContainer) return;
      if (message.error) {
        loadingMore = false;
        pendingWheelDelta = 0;
        updateLoadStatus(text.sourceLoadingFailed + message.error, true);
        pendingDirection = undefined;
        return;
      }
      const direction = message.direction;
      const existing = codeContainer.querySelectorAll('.line');
      const anchor = direction === 'before'
        ? existing[0]
        : existing[existing.length - 1];
      const anchorTop = anchor?.offsetTop ?? 0;
      const scrollLeft = codeContainer.scrollLeft;
      if (message.html) {
        codeContainer.insertAdjacentHTML(
          direction === 'before' ? 'afterbegin' : 'beforeend',
          message.html
        );
      }
      for (const line of codeContainer.querySelectorAll('.line[data-line]')) {
        const number = Number(line.dataset.line);
        if (number < message.startLine || number > message.endLine) {
          line.remove();
        }
      }
      if (anchor?.isConnected) {
        codeContainer.scrollTop += anchor.offsetTop - anchorTop;
      }
      codeContainer.scrollLeft = scrollLeft;
      lastScrollTop = codeContainer.scrollTop;
      hasBefore = Boolean(message.hasBefore);
      hasAfter = Boolean(message.hasAfter);
      startLine = Number(message.startLine);
      endLine = Number(message.endLine);
      loadingMore = false;
      updateLoadStatus();
      scheduleScrollSave();
      const queued = pendingDirection;
      pendingDirection = undefined;
      const wheelDelta = takeWheelDelta(direction);
      requestAnimationFrame(() => {
        if (wheelDelta !== 0) {
          codeContainer.scrollTop += wheelDelta;
          lastScrollTop = codeContainer.scrollTop;
          requestAtScrollEdge(direction);
          scheduleScrollSave();
        }
        if (queued) {
          requestMore(queued);
        }
      });
    });
    if (restoredScroll && codeContainer) {
      const anchor = codeContainer.querySelector(
        '.line[data-line="' + restoredScroll.anchorLine + '"]'
      );
      if (anchor) {
        const first = codeContainer.querySelector('.line[data-line]');
        codeContainer.scrollTop = anchor.offsetTop - first.offsetTop + restoredScroll.anchorOffset;
        codeContainer.scrollLeft = restoredScroll.scrollLeft;
      }
    } else if (initialAnchorLine !== null && codeContainer) {
      const anchor = codeContainer.querySelector(
        '.line[data-line="' + initialAnchorLine + '"]'
      );
      const first = codeContainer.querySelector('.line[data-line]');
      if (anchor && first) {
        codeContainer.scrollTop = Math.max(0, anchor.offsetTop - first.offsetTop);
      }
    }
    lastScrollTop = codeContainer?.scrollTop ?? 0;
    updateLoadStatus();
    codeContainer?.classList.remove('initializing');
    function sourcePosition(event, allowLineFallback = false) {
      const code = event.target.closest && event.target.closest('code[data-line]');
      if (!code) {
        if (!allowLineFallback) return undefined;
        let line = event.target.closest && event.target.closest('.line[data-line]');
        if (!line && codeContainer) {
          const lines = [...codeContainer.querySelectorAll('.line[data-line]')];
          line = lines.find(candidate => {
            const bounds = candidate.getBoundingClientRect();
            return event.clientY >= bounds.top && event.clientY <= bounds.bottom;
          });
          if (!line && lines.length > 0) {
            const firstBounds = lines[0].getBoundingClientRect();
            line = event.clientY < firstBounds.top ? lines[0] : lines[lines.length - 1];
          }
        }
        return line ? { line: Number(line.dataset.line), character: 0 } : undefined;
      }
      let range;
      if (document.caretRangeFromPoint) {
        range = document.caretRangeFromPoint(event.clientX, event.clientY);
      } else if (document.caretPositionFromPoint) {
        const caret = document.caretPositionFromPoint(event.clientX, event.clientY);
        if (caret) range = { startContainer: caret.offsetNode, startOffset: caret.offset };
      }
      if (!range || !code.contains(range.startContainer)) return undefined;
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let character = 0;
      let node;
      while ((node = walker.nextNode())) {
        if (node === range.startContainer) {
          character += range.startOffset;
          return { line: Number(code.dataset.line), character };
        }
        character += node.textContent.length;
      }
      return undefined;
    }
    document.querySelector('.code')?.addEventListener('click', event => {
      if (!window.getSelection().isCollapsed) return;
      const position = sourcePosition(event);
      if (!position) return;
      const scroll = scrollPosition();
      clearTimeout(clickTimer);
      clickTimer = setTimeout(
        () => vscode.postMessage({ type: 'previewDefinition', renderId, ...position, ...scroll }),
        250
      );
    });
    document.querySelector('.code')?.addEventListener('dblclick', event => {
      clearTimeout(clickTimer);
      const position = sourcePosition(event, true);
      if (position) vscode.postMessage({ type: 'openPosition', renderId, ...position });
    });
    const copyButton = document.getElementById('copy-toggle');
    const copyMenu = document.getElementById('copy-menu');
    let selectionToCopy;
    function rememberSelection() {
      const selection = window.getSelection();
      selectionToCopy = selection?.anchorNode && document.querySelector('.code')?.contains(selection.anchorNode)
        ? selection.toString() : '';
    }
    function closeCopyMenu(refocus) {
      copyMenu.hidden = true;
      copyButton.setAttribute('aria-expanded', 'false');
      if (refocus) copyButton.focus();
    }
    copyButton.addEventListener('mousedown', event => { rememberSelection(); event.preventDefault(); });
    copyButton.addEventListener('click', event => {
      clearTimeout(clickTimer);
      if (!copyMenu.hidden) { closeCopyMenu(true); return; }
      if (!event.detail) rememberSelection();
      copyMenu.hidden = false;
      copyButton.setAttribute('aria-expanded','true');
      const rect = copyButton.getBoundingClientRect();
      copyMenu.style.right = Math.max(4, Math.min(innerWidth - copyMenu.offsetWidth - 4, innerWidth - rect.right)) + 'px';
      copyMenu.style.top = rect.bottom + 'px';
      copyMenu.firstElementChild.focus();
    });
    copyMenu.addEventListener('click', event => {
      const type = event.target.closest('button')?.dataset.action;
      if (type) {
        vscode.postMessage({type, selection: type === 'copyCode' ? selectionToCopy : undefined});
        closeCopyMenu(true);
      }
    });
    copyMenu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeCopyMenu(true); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = Array.from(copyMenu.children);
        const index = items.indexOf(document.activeElement);
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    });
    for (const name of ['pointerdown','focusin']) document.addEventListener(name, event => {
      if (!copyMenu.hidden && !copyMenu.contains(event.target) && !copyButton.contains(event.target)) closeCopyMenu(false);
    });
    // Focus can leave this document entirely (editor, another pane, or application).
    window.addEventListener('blur', () => closeCopyMenu(false));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) closeCopyMenu(false);
    });
    document.querySelector('.heading')?.addEventListener('click', event => {
      const action = event.target.closest && event.target.closest('button[data-action]');
      if (!action || action.disabled) return;
      const type = action.dataset.action;
      clearTimeout(clickTimer);
      if (type === 'back' || type === 'forward') saveScroll();
      vscode.postMessage({
        type, renderId,
        session: Number(action.closest('.candidates')?.dataset.session)
      });
    });
    vscode.postMessage({ type: 'previewReady', renderId });
  </script>` : ""}
</body>
</html>`;
}
