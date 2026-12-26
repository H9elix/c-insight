import type { InsightLogger } from "../diagnostics/logger";
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { COMMANDS } from "../ids";

export function indexScopeId(): string | undefined {
  const roots = vscode.workspace.workspaceFolders?.map(folder => folder.uri.toString());
  return roots?.length ? createHash("sha256").update(JSON.stringify(roots)).digest("hex") : undefined;
}

type Decision = "allow" | "mute";

/** Consent belongs to a set of roots, independently of the optional browsing session. */
export class IndexConsent implements vscode.Disposable {
  private scope = indexScopeId();
  private decision: Decision | undefined;
  private verified = false;
  private interrupted = false;
  private pendingRebuild = false;
  private revision = 0;
  private prompted = new Set<string>();
  private probe?: Promise<void>;
  private disposed = false;
  private readonly changed = new vscode.EventEmitter<"reset" | "existing" | "rebuild" | "interrupted" | Decision>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly state: vscode.Memento, private readonly existingIndex: () => Promise<boolean>,
    private readonly log: InsightLogger) { this.decision = this.read(); }

  get required(): boolean { return !!this.scope && !this.interrupted && (this.decision !== "allow" || this.pendingRebuild); }
  get needsValidation(): boolean { return this.interrupted || (this.decision === "allow" && !this.verified && !this.pendingRebuild); }
  get needsRebuild(): boolean { return this.pendingRebuild; }
  private read(): Decision | undefined {
    return this.scope ? this.state.get<Decision>("builtinConsent." + this.scope) : undefined;
  }

  reset(): void {
    this.revision++;
    this.scope = indexScopeId();
    this.decision = this.read();
    this.verified = this.pendingRebuild = this.interrupted = false;
    this.probe = undefined;
    this.changed.fire("reset");
  }

  allow(): void { if (this.scope && !this.verified) this.remember("allow"); }

  private remember(decision: Decision, existing = false): void {
    if (!this.scope || this.disposed) return;
    this.revision++;
    this.decision = decision;
    this.verified = decision === "allow";
    this.pendingRebuild = this.interrupted = false;
    void this.state.update("builtinConsent." + this.scope, decision).then(undefined, error =>
      this.log.warn("Index", "Could not persist index preference", error));
    this.changed.fire(existing ? "existing" : decision);
  }

  // Do not restart a memory-intensive read on every editor request.
  retryCheck(): Promise<void> {
    if (this.interrupted) {
      this.interrupted = false;
      this.probe = undefined;
    }
    return this.check(true);
  }

  // Prior approval permits warm reuse, not silently starting over. Only probe
  // an approved project on demand; activating an empty window stays lazy.
  async check(demand = false): Promise<void> {
    const initial = this.required && !this.decision;
    if (this.disposed || (!initial && !(demand && this.needsValidation))) return;
    const revision = this.revision;
    await (this.probe ??= this.existingIndex().catch(error => {
      if (error?.name === "IndexProtection") return undefined;
      this.log.warn("Index", "Could not check the existing index", error);
      return false;
    }).then(valid => {
      if (this.disposed || revision !== this.revision) return;
      if (valid === undefined) {
        this.interrupted = true;
        this.changed.fire("interrupted");
      } else if (valid && !this.decision) this.remember("allow", true);
      else if (valid) this.verified = true;
      else if (this.needsValidation) {
        this.pendingRebuild = true;
        this.changed.fire("rebuild");
        this.suggest();
      }
    }));
  }

  suggest(): void {
    const prompt = (this.pendingRebuild ? "rebuild:" : "build:") + this.scope;
    if (!this.required || this.decision === "mute" || !this.scope || this.prompted.has(prompt) || this.disposed) return;
    const revision = this.revision;
    void this.check().then(async () => {
      if (this.disposed || revision !== this.revision || !this.required || !this.scope || this.prompted.has(prompt) ||
          vscode.workspace.getConfiguration("cInsight").get("engine") !== "builtin") return;
      this.prompted.add(prompt);
      const build = this.pendingRebuild ? vscode.l10n.t("Rebuild Index") : vscode.l10n.t("Build Index");
      const later = this.pendingRebuild ? vscode.l10n.t("Rebuild Later") : vscode.l10n.t("Not Now");
      const mute = vscode.l10n.t("Don't Ask Again for This Project");
      const change = vscode.l10n.t("Switch Analysis Engine…");
      const answer = this.pendingRebuild
        ? await vscode.window.showInformationMessage(
          vscode.l10n.t("C Insight: The saved index is missing or incompatible. Rebuild the Built-in Index now? This will scan and parse the project's C/C++ files."),
          build, later, change)
        : await vscode.window.showInformationMessage(
          vscode.l10n.t("C Insight: Build the Built-in Index for this project? Definitions, references and calls require an index. Large projects may take time and disk space."),
          build, later, mute, change);
      if (this.disposed || revision !== this.revision || this.scope !== indexScopeId() ||
          vscode.workspace.getConfiguration("cInsight").get("engine") !== "builtin") return;
      if (answer === build) await vscode.commands.executeCommand(COMMANDS.BUILTIN_UPDATE_INDEX);
      else if (answer === mute) this.remember("mute");
      else if (answer === change) await vscode.commands.executeCommand(COMMANDS.SELECT_ENGINE);
    }).catch(error => this.log.error("Index", "Index setup failed", error));
  }

  dispose(): void { this.disposed = true; this.changed.dispose(); }
}
