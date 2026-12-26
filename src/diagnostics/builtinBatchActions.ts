import * as vscode from "vscode";
import type { AnalysisBackend } from "../builtin/builtinService";
import { indexScopeId } from "../builtin/indexConsent";
import { actionableSkips, activeCount, ignoredCount, INDEX_ENCODINGS, SKIP_PAGE_SIZE, type BuiltinSkippedFile, type IndexEncoding, type SkipGroup } from "../builtin/model";
import { MiB } from "../builtin/resourceLimits";
import { impact } from "./builtinLimitActions";
import { byteSize, reasonLabel, reasons } from "./builtinSkipLabels";

type Service = NonNullable<AnalysisBackend["indexDiagnostics"]>;
type Operation = "ignore" | "ignored" | "retry" | "allow" | "limits" | "copy" | "encoding";
type FileOperation = Exclude<Operation, "ignored" | "limits">;
interface Action extends vscode.QuickPickItem { op: Operation }
interface Candidate extends vscode.QuickPickItem { file: BuiltinSkippedFile; ignored: boolean }

function title(op: Operation): string {
  switch (op) {
    case "ignore": return vscode.l10n.t("Ignore Selected Warnings");
    case "ignored": return vscode.l10n.t("Restore Selected Warnings");
    case "retry": return vscode.l10n.t("Retry Selected Files");
    case "encoding": return vscode.l10n.t("Set Index Encoding for Selected Files…");
    case "allow": return vscode.l10n.t("Allow Larger Files Individually…");
    case "limits": return vscode.l10n.t("Remove File Size Exceptions…");
    case "copy": return vscode.l10n.t("Copy Selected File Paths");
  }
}

function actions(service: Service): Action[] {
  const stats = service.status;
  const items: Action[] = [];
  const add = (op: Operation, count: number) => {
    if (count) items.push({ label: title(op), description: String(count), op });
  };
  add("ignore", actionableSkips(stats));
  add("ignored", service.ignored.length);
  add("encoding", stats.skipReasons?.encoding ?? 0);
  add("retry", stats.skipped);
  add("allow", stats.skipReasons?.size ?? 0);
  add("limits", service.fileLimits.size);
  add("copy", stats.skipped);
  return items;
}

function checkScope(scope: string): void {
  if (scope !== indexScopeId() || vscode.workspace.getConfiguration("cInsight").get("engine") !== "builtin") {
    throw new Error(vscode.l10n.t("The workspace or index configuration changed. Run the index command again."));
  }
}

function checkRevision(service: Service, revision: number | undefined): void {
  if (!service.status.available || revision !== service.status.skipRevision) {
    throw new Error(vscode.l10n.t("The list of skipped files changed. Reopen the batch action."));
  }
}

function pathLabel(uri: string): string {
  return vscode.workspace.asRelativePath(vscode.Uri.parse(uri));
}

function pick<T extends vscode.QuickPickItem>(op: Operation, rows: T[]) {
  return vscode.window.showQuickPick(rows, {
    title: title(op), canPickMany: true, matchOnDescription: true, matchOnDetail: true,
    placeHolder: vscode.l10n.t("Filter by file, path or reason. Select one or more items."),
  });
}

function candidate(file: BuiltinSkippedFile, ignored: boolean, op: FileOperation): Candidate {
  const details = [reasonLabel(file.reason)];
  if (ignored) details.push(vscode.l10n.t("Ignored warnings"));
  if (file.size !== undefined) details.push(byteSize(file.size));
  if (op === "allow") details.push(`→ ${Math.ceil(file.size! / MiB)} MiB`);
  return { label: pathLabel(file.uri), description: details.join(" · "), file, ignored };
}

// Snapshot pages are fetched only for the requested operation, independent of tree expansion.
async function candidates(service: Service, op: FileOperation, activeOnly = false): Promise<Candidate[]> {
  const stats = service.status, revision = stats.skipRevision!;
  checkRevision(service, revision);
  const specific = op === "allow" ? "size" : op === "encoding" ? "encoding" : undefined;
  const groups: SkipGroup[] = specific ? [specific] : reasons.filter(reason => op !== "ignore" || reason !== "binary");
  if (!activeOnly && op !== "ignore" && (!specific || stats.ignoredReasons?.[specific])) groups.push("ignored");
  const count = (group: SkipGroup) => group === "ignored" ? ignoredCount(stats) : activeCount(stats, group);
  const load = async (token?: vscode.CancellationToken) => {
    const rows: Candidate[] = [];
    for (const reason of groups) {
      for (let offset = 0; offset < count(reason); offset += SKIP_PAGE_SIZE) {
        if (token?.isCancellationRequested) throw new vscode.CancellationError();
        const page = await service.skipPage({ revision, reason, offset });
        checkRevision(service, revision);
        for (const file of page) {
          if (specific && file.reason !== specific) continue;
          if (op === "allow" && (file.reason !== "size" || !file.size)) continue;
          rows.push(candidate(file, reason === "ignored", op));
        }
      }
    }
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    return rows;
  };
  if (groups.reduce((n, group) => n + count(group), 0) <= SKIP_PAGE_SIZE) return load();
  return vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Loading skipped files…"), cancellable: true,
  }, (_, token) => load(token));
}

function notify(op: Operation, processed: number, stale: number): void {
  void vscode.window.showInformationMessage(vscode.l10n.t("{action}: {count} processed, {stale} no longer applicable.", {
    action: title(op), count: processed, stale,
  }));
}

async function coverageSummary(service: Service, scope: string, uris: string[], stale: number): Promise<void> {
  checkScope(scope);
  const result = await service.fileCoverage(uris);
  checkScope(scope);
  const indexed = result.filter(state => state === "indexed").length;
  const skipped = result.filter(state => typeof state === "object").length;
  void vscode.window.showInformationMessage(vscode.l10n.t("Selected files: {indexed} indexed, {skipped} still skipped, {stale} no longer applicable.", {
    indexed, skipped, stale: stale + result.length - indexed - skipped,
  }));
}

type EncodingTarget = { uri: string; reason?: BuiltinSkippedFile["reason"]; ignored?: boolean; managed?: boolean };
const encodingNames: Record<IndexEncoding, string> = {
  gbk: "GBK", gb18030: "GB18030", gb2312: "GB2312", utf8: "UTF-8",
  utf16le: "UTF-16 LE", utf16be: "UTF-16 BE", big5: "Big5", shiftjis: "Shift JIS",
};

/** Only enumerate metadata on explicit request, never open documents to populate a picker. */
export async function pickEncodingFiles(service: Service, manage: boolean): Promise<void> {
  const scope = indexScopeId();
  if (!scope || !service.status.available) return;
  const rules = service.fileEncodings, revision = service.status.skipRevision;
  const rows: (vscode.QuickPickItem & EncodingTarget)[] = [];
  if (manage) {
    for (const [uri, encoding] of rules) rows.push({ label: pathLabel(uri), uri, managed: true, description: encodingNames[encoding] });
  } else {
    for (const { uri, encoding } of await service.indexedEncodings()) {
      rows.push({ label: pathLabel(uri), uri, description: encoding.toUpperCase() });
    }
    for (const { file, ignored } of await candidates(service, "retry")) {
      if (file.reason !== "binary") rows.push({ label: pathLabel(file.uri), uri: file.uri, reason: file.reason, ignored,
        description: reasonLabel(file.reason) });
    }
  }
  checkScope(scope);
  checkRevision(service, revision);
  rows.sort((a, b) => a.label.localeCompare(b.label));
  if (!rows.length) return;
  const selected = await vscode.window.showQuickPick(rows, {
    title: manage ? vscode.l10n.t("Manage Index Encoding Overrides…") : vscode.l10n.t("Set Index Encoding for Project Sources…"),
    canPickMany: true, matchOnDescription: true, placeHolder: vscode.l10n.t("Filter by file, path or encoding. Select one or more items."),
  });
  if (!selected?.length) return;
  checkScope(scope);
  await chooseIndexEncoding(service, selected, rules);
}

export async function chooseIndexEncoding(service: Service, selected: EncodingTarget[], rules = service.fileEncodings): Promise<void> {
  const scope = indexScopeId();
  if (!scope || !service.status.available) return;
  const choices: (vscode.QuickPickItem & { encoding?: IndexEncoding })[] =
    INDEX_ENCODINGS.map(encoding => ({ label: encodingNames[encoding], encoding }));
  if (selected.some(row => rules.has(row.uri))) choices.unshift({ label: vscode.l10n.t("Restore Automatic Detection") });
  const choice = await vscode.window.showQuickPick(choices, {
    title: vscode.l10n.t("Index encoding · {count} file(s)", { count: selected.length }),
    placeHolder: vscode.l10n.t("Remember in this workspace and update the index. Source files and VS Code settings will not change."),
  });
  if (!choice) return;
  checkScope(scope);
  const revision = service.status.skipRevision;
  const states = await service.fileCoverage(selected.map(row => row.uri));
  checkScope(scope);
  checkRevision(service, revision);
  const current = service.fileEncodings;
  const valid = selected.filter(({ uri, reason, ignored, managed }, i) => {
    if (rules.get(uri) !== current.get(uri) || (!choice.encoding && !current.has(uri))) return false;
    if (managed && !choice.encoding) return true; // Allow removal of rules for deleted files.
    if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(uri))) return false;
    const state = states[i];
    if (managed) return state === "indexed" || (typeof state === "object" && state.reason !== "binary");
    return reason ? typeof state === "object" && state.reason === reason && state.ignored === ignored : state === "indexed";
  }).map(row => row.uri);
  if (!valid.length) return notify("encoding", 0, selected.length);
  await service.setFileEncodings(valid, choice.encoding);
  await coverageSummary(service, scope, valid, selected.length - valid.length);
}

async function restoreWarnings(service: Service, scope: string): Promise<void> {
  // Include historical rules even after a file was fixed or removed.
  const rows = service.ignored.map(rule => ({ label: pathLabel(rule.uri), description: reasonLabel(rule.reason), rule }));
  const selected = await pick("ignored", rows);
  if (!selected?.length) return;
  checkScope(scope);
  const saved = new Set(service.ignored.map(rule => rule.reason + ":" + rule.uri));
  const rules = selected.map(row => row.rule).filter(rule => saved.has(rule.reason + ":" + rule.uri));
  await service.setIgnoredRules(rules, false);
  notify("ignored", rules.length, selected.length - rules.length);
}

async function revokeLimits(service: Service, scope: string): Promise<void> {
  const rows = [...service.fileLimits].map(([uri, cap]) => ({ label: pathLabel(uri), description: byteSize(cap), uri, cap }));
  const selected = await pick("limits", rows);
  if (!selected?.length) return;
  checkScope(scope);
  const apply = service.status.workerFailed ? vscode.l10n.t("Restore File Size Limit") : vscode.l10n.t("Restore Limit and Update Index");
  const question = vscode.l10n.t("Restore the workspace size limit for {count} files?", { count: selected.length });
  if (await vscode.window.showWarningMessage(question, { modal: true,
    detail: vscode.l10n.t("Files over the workspace limit will be skipped again.") }, apply) !== apply) return;
  checkScope(scope);
  const limits = service.fileLimits;
  const valid = selected.filter(row => limits.get(row.uri) === row.cap);
  if (!valid.length) return notify("limits", 0, selected.length);
  await service.setFileLimits(new Map(valid.map(row => [row.uri, undefined])));
  if (service.status.workerFailed) {
    const reload = vscode.l10n.t("Reload Window");
    void vscode.window.showInformationMessage(vscode.l10n.t("File size limit restored. Reload the window to restart the Built-in Index."), reload)
      .then(answer => { if (answer === reload) void vscode.commands.executeCommand("workbench.action.reloadWindow"); });
  } else await coverageSummary(service, scope, valid.map(row => row.uri), selected.length - valid.length);
}

async function confirmLimits(selected: Candidate[]): Promise<boolean> {
  if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Requires workspace trust"));
  const max = selected.reduce((n, row) => Math.max(n, Math.ceil(row.file.size! / MiB)), 0);
  const summary = vscode.l10n.t("Approve individual size exceptions for {count} files?", { count: selected.length });
  const detail = vscode.l10n.t("Each file gets its own limit rounded up to a whole MiB. Largest limit: {max} MiB. The total budget still applies. Very large files can exhaust memory.", { max });
  const apply = vscode.l10n.t("Apply and Update Index");
  return await vscode.window.showWarningMessage(summary, { modal: true, detail: detail + "\n" + impact() }, apply) === apply;
}

export async function runBatchFileAction(service: Service, entry: "batch" | "ignored" | "limits"): Promise<void> {
  const scope = indexScopeId();
  if (!scope) return;
  const op = entry === "batch" ? (await vscode.window.showQuickPick(actions(service), {
    title: vscode.l10n.t("Batch Process Skipped Files…"),
  }))?.op : entry;
  if (!op) return;
  checkScope(scope);
  if (op === "limits") return revokeLimits(service, scope);
  if (op === "ignored") return restoreWarnings(service, scope);
  return applyBatch(service, scope, op, await candidates(service, op));
}

/** Status actions only offer outstanding warnings. Reuse the page snapshot for retry. */
export async function repairCandidates(service: Service, op: "encoding" | "allow") {
  const scope = indexScopeId();
  if (!scope || !service.status.available) return;
  const rows = await candidates(service, op, true);
  checkScope(scope);
  if (!rows.length) return;
  return {
    files: rows.map(row => row.file),
    apply: () => applyBatch(service, scope, op, rows),
    retry: () => applyBatch(service, scope, "retry", rows),
  };
}

async function applyBatch(service: Service, scope: string, op: FileOperation, rows: Candidate[]): Promise<void> {
  checkScope(scope);
  if (!rows.length) return;
  const selected = await pick(op, rows);
  if (!selected?.length) return;
  checkScope(scope);
  if (op === "encoding") return chooseIndexEncoding(service, selected.map(row => ({
    uri: row.file.uri, reason: row.file.reason, ignored: row.ignored,
  })));
  if (op === "allow" && !await confirmLimits(selected)) return;
  checkScope(scope);

  // A save while the picker was open may have fixed only some of the selected files.
  const revision = service.status.skipRevision;
  const states = await service.fileCoverage(selected.map(row => row.file.uri));
  checkScope(scope);
  checkRevision(service, revision);
  const valid = selected.filter(({ file, ignored }, i) => {
    const state = states[i];
    return typeof state === "object" && state.reason === file.reason && state.ignored === ignored &&
      (op !== "allow" || state.size === file.size) && vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(file.uri));
  }).map(row => row.file);
  const stale = selected.length - valid.length;
  if (!valid.length) return notify(op, 0, stale);
  if (op === "ignore") {
    await service.setIgnoredRules(valid, true);
    return notify(op, valid.length, stale);
  }
  const uris = valid.map(file => file.uri);
  if (op === "copy") {
    await vscode.env.clipboard.writeText(uris.map(uri => vscode.Uri.parse(uri).fsPath).join("\n"));
    return notify(op, uris.length, stale);
  }
  if (op === "allow") {
    await service.setFileLimits(new Map(valid.map(file => [file.uri, Math.ceil(file.size! / MiB) * MiB])));
  } else {
    await service.retryFiles(uris.map(uri => vscode.Uri.parse(uri)));
  }
  await coverageSummary(service, scope, uris, stale);
}
