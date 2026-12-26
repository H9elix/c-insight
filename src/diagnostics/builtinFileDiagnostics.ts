import { basename } from "node:path";
import * as vscode from "vscode";
import type { AnalysisBackend } from "../builtin/builtinService";
import { actionableSkips, activeCount, ignoredCount, SKIP_PAGE_SIZE, type BuiltinIndexStats, type BuiltinSkippedFile, type SkipGroup, type SkipPage } from "../builtin/model";
import { INTERNAL_COMMANDS } from "../ids";
import { indexScopeId } from "../builtin/indexConsent";
import { saveGuidedSetting } from "../configuration/guidedSetting";
import { budgetAdvice, exclusionOption, fileException, increaseLimit, type FileOption } from "./builtinLimitActions";
import { advice, byteSize, modelUsage, reasonLabel, reasons } from "./builtinSkipLabels";
import { chooseIndexEncoding, pickEncodingFiles, repairCandidates, runBatchFileAction } from "./builtinBatchActions";
import { fileLimit, MiB, workspaceMaxMiB } from "../builtin/resourceLimits";
import type { TreeNode } from "../views/treeNode";

type Service = NonNullable<AnalysisBackend["indexDiagnostics"]>;
type FileAction = SkipPage & { uri: string };
export const SKIPS_ID = "builtin-skips";

function fileNode(file: BuiltinSkippedFile, page: SkipPage, cap: number): TreeNode {
  const uri = vscode.Uri.parse(file.uri);
  const sizes = [file.size !== undefined ? byteSize(file.size) : "",
    file.modelBytes !== undefined ? vscode.l10n.t("Model: {size}", { size: byteSize(file.modelBytes) }) : ""].filter(Boolean);
  const label = basename(uri.fsPath);
  return {
    id: SKIPS_ID + ":" + file.uri, label, icon: new vscode.ThemeIcon("file-code"),
    description: [...page.reason === "ignored" ? [reasonLabel(file.reason)] : [], ...sizes, vscode.workspace.asRelativePath(uri)].join(" · "),
    tooltip: [uri.fsPath, reasonLabel(file.reason), ...sizes, file.reason === "size" && vscode.l10n.t("Current limit: {size}", { size: byteSize(cap) }),
      file.warning, advice(file.reason)].filter(Boolean).join("\n"),
    command: { command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, title: label, arguments: [{ ...page, uri: file.uri }] },
  };
}

function category(service: Service, revision: number, reason: SkipGroup, count: number): TreeNode {
  const id = SKIPS_ID + ":" + reason;
  const load = (offset: number) => async () => {
    const page = { revision, reason, offset };
    const limits = service.fileLimits, limit = service.status.maximumFileSize ?? 0;
    return (await service.skipPage(page)).map(file => fileNode(file, page, fileLimit(limit, limits.get(file.uri))));
  };
  return {
    id, label: reason === "ignored" ? vscode.l10n.t("Ignored warnings") : reasonLabel(reason),
    description: String(count), tooltip: reason === "ignored" ? undefined : advice(reason),
    icon: new vscode.ThemeIcon(reason === "binary" || reason === "ignored" ? "info" : "warning"),
    ...count <= SKIP_PAGE_SIZE ? { loadChildren: load(0) } : {
      children: Array.from({ length: Math.ceil(count / SKIP_PAGE_SIZE) }, (_, i) => {
        const offset = i * SKIP_PAGE_SIZE;
        return { id: id + ":" + offset, label: `${offset + 1}–${Math.min(offset + SKIP_PAGE_SIZE, count)}`, loadChildren: load(offset) };
      }),
    },
  };
}

export function builtinFileNodes(stats?: BuiltinIndexStats, service?: Service): TreeNode[] {
  if (!stats || stats.needsConsent) return [];
  const model = modelUsage(stats);
  const nodes: TreeNode[] = [];
  const budget = budgetAdvice(stats);
  if (model) nodes.push({ id: "builtin-budget", label: vscode.l10n.t("Index model budget"), description: model.usage,
    icon: new vscode.ThemeIcon("database"), tooltip: [model.usage, ...model.details, !stats.progress && budget].filter(Boolean).join("\n") });
  if (service && stats.available) {
    const add = (label: string, arg: string, description: string) => nodes.push({
      id: SKIPS_ID + ":fix:" + (arg === "exclude" ? "budget" : arg), label, description, tooltip: description, icon: new vscode.ThemeIcon("settings-gear"),
      command: { title: label, command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arguments: [arg] },
    });
    if (stats.files || stats.skipped) add(vscode.l10n.t("Set Index Encoding for Project Sources…"), "sources", "");
    const overrides = service.fileEncodings.size;
    if (overrides) add(vscode.l10n.t("Manage Index Encoding Overrides…"), "encodings", String(overrides));
    if (stats.budgetSkippedBytes) {
      const option = increaseLimit(service, "maximumIndexSize");
      add(option?.label ?? vscode.l10n.t("Check Index Exclusions"), option ? "budget" : "exclude", budget);
    }
    if (stats.skipReasons?.size) {
      const option = increaseLimit(service, "maximumFileSize");
      const limit = byteSize(stats.maximumFileSize!);
      if (option) add(option.label, "size", limit);
      else nodes.push({ label: vscode.l10n.t("Workspace File Size Limit"), description: limit });
    }
  }
  if (service && stats.available && stats.skipped) {
    const label = vscode.l10n.t("Batch Process Skipped Files…");
    nodes.push({ id: SKIPS_ID + ":batch", label, icon: new vscode.ThemeIcon("checklist"),
      command: { title: label, command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arguments: ["batch"] } });
  }
  if (service?.fileLimits.size) {
    const label = vscode.l10n.t("Manage File Size Exceptions…");
    nodes.push({ label, description: String(service.fileLimits.size), icon: new vscode.ThemeIcon("settings-gear"),
      command: { title: label, command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arguments: ["limits"] } });
  }
  const groups = service && stats.available ? reasons.flatMap(reason => {
    const count = activeCount(stats, reason);
    return count ? [category(service, stats.skipRevision!, reason, count)] : [];
  }) : [];
  if (service && stats.available && ignoredCount(stats)) groups.push(category(service, stats.skipRevision!, "ignored", ignoredCount(stats)));
  nodes.push({ id: SKIPS_ID, label: vscode.l10n.t("Skipped files"), description: String(stats.skipped),
    icon: new vscode.ThemeIcon(actionableSkips(stats) ? "warning" : stats.skipped ? "info" : "pass"), children: groups.length ? groups : undefined });
  if (service?.ignored.length) {
    const label = vscode.l10n.t("Manage Ignored Warnings…");
    nodes.push({ label, description: String(service.ignored.length), icon: new vscode.ThemeIcon("bell-slash"),
      command: { title: label, command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arguments: ["ignored"] } });
  }
  return nodes;
}

function fallbackOption(service: Service, uri: vscode.Uri, enabled: boolean, revision: number | undefined): FileOption {
  const scope = indexScopeId();
  const impact = enabled ? vscode.l10n.t("Some GB-encoded files may be skipped after the index updates.")
    : vscode.l10n.t("Updates the index. Other non-UTF-8 files may be misread as GB18030.");
  return {
    label: enabled ? vscode.l10n.t("Disable GB18030 Fallback…") : vscode.l10n.t("Enable GB18030 Fallback…"),
    detail: impact,
    async run() {
      const result = await saveGuidedSetting({
        key: "cInsight.builtin.gb18030Fallback", value: !enabled, resource: uri, impact,
        valid: () => scope === indexScopeId() && !!service.status.available && service.status.skipRevision === revision,
      });
      if (result?.effective && scope === indexScopeId()) await service.whenIdle();
    },
  };
}

export async function reviewFileSizeLimit(service: Service): Promise<void> {
  const scope = indexScopeId();
  const stats = service.status, count = activeCount(stats, "size");
  if (!scope || !stats.available || !count || !stats.maximumFileSize) return;
  const increase = increaseLimit(service, "maximumFileSize");
  const options: FileOption[] = increase ? [increase] : [];
  options.push({
    label: vscode.l10n.t("Allow Larger Files Individually…"),
    run: async () => (await repairCandidates(service, "allow"))?.apply(),
  }, exclusionOption());
  const choice = await vscode.window.showQuickPick(options, {
    title: vscode.l10n.t("File size limit: {size} · {count} affected file(s)", { size: byteSize(stats.maximumFileSize), count }),
  });
  if (scope === indexScopeId()) await choice?.run();
}

export async function reviewEncodingFailures(service: Service): Promise<void> {
  const revision = service.status.skipRevision;
  const repairs = await repairCandidates(service, "encoding");
  if (!repairs) return;
  const options: FileOption[] = [{ label: vscode.l10n.t("Set Index Encoding for Selected Files…"), run: repairs.apply }];
  // In multi-root workspaces, resolve resource settings against the affected folder.
  const folders = new Set<number>();
  const overrides = service.fileEncodings;
  for (const file of repairs.files) {
    if (!file.canTryGB18030 || overrides.has(file.uri)) continue;
    const uri = vscode.Uri.parse(file.uri), folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || folders.has(folder.index)) continue;
    folders.add(folder.index);
    if (vscode.workspace.getConfiguration("cInsight.builtin", uri).get("gb18030Fallback")) continue;
    options.push({ ...fallbackOption(service, uri, false, revision), description: folder.name });
  }
  options.push({ label: vscode.l10n.t("Retry Selected Files"), run: repairs.retry });
  const choice = await vscode.window.showQuickPick(options, {
    title: vscode.l10n.t("Resolve Decoding Failures ({count})", { count: repairs.files.length }),
  });
  await choice?.run();
}

export async function runBuiltinFileAction(service: Service, arg: unknown): Promise<void> {
  const scope = indexScopeId();
  if (arg === "sources" || arg === "encodings") return pickEncodingFiles(service, arg === "encodings");
  if (arg === "batch" || arg === "limits" || arg === "ignored") return runBatchFileAction(service, arg);
  if (arg === "exclude") { await vscode.commands.executeCommand("workbench.action.openSettings", "cInsight.builtin.exclude"); return; }
  if (arg === "budget" || arg === "size") {
    if (service.status.available && service.status.skipReasons?.[arg]) {
      await increaseLimit(service, arg === "budget" ? "maximumIndexSize" : "maximumFileSize")?.run();
    }
    return;
  }
  const action = arg as FileAction;
  if (!action || (action.reason !== "ignored" && !reasons.includes(action.reason)) || !Number.isSafeInteger(action.offset) || action.offset < 0) return;
  const file = (await service.skipPage(action)).find(item => item.uri === action.uri);
  if (!file) return;
  const uri = vscode.Uri.parse(file.uri);
  const options: FileOption[] = [];
  const setting = (label: string, name: string) => options.push({ label, run: () => vscode.commands.executeCommand("workbench.action.openSettings", name) });
  if (file.reason === "encoding") {
    options.push({ label: vscode.l10n.t("Set Index Encoding…"), description: service.fileEncodings.get(file.uri)?.toUpperCase(),
      run: () => chooseIndexEncoding(service, [{ uri: file.uri, reason: file.reason, ignored: action.reason === "ignored" }]) });
    const enabled = vscode.workspace.getConfiguration("cInsight.builtin", uri).get<boolean>("gb18030Fallback", false);
    if (enabled || file.canTryGB18030) options.push(fallbackOption(service, uri, enabled, action.revision));
    setting(vscode.l10n.t("Check File Encoding"), "files.encoding");
  }
  if (file.reason === "size" && file.size) {
    const limit = Math.ceil(file.size / MiB);
    options.push(fileException(service, file));
    const option = increaseLimit(service, "maximumFileSize", limit);
    if (option && limit <= workspaceMaxMiB.maximumFileSize) options.push(option);
  }
  if (file.reason === "budget") {
    const option = increaseLimit(service, "maximumIndexSize");
    if (option) options.push(option);
    else options.push({ label: vscode.l10n.t("Check Index Exclusions"), detail: budgetAdvice(service.status),
      run: () => vscode.commands.executeCommand("workbench.action.openSettings", "cInsight.builtin.exclude") });
  }
  options.push({ label: vscode.l10n.t("Retry This File"), run: () => service.retryFile(uri) });
  if (file.reason !== "binary") {
    const restore = action.reason === "ignored";
    options.push({ label: restore ? vscode.l10n.t("Restore This Warning") : vscode.l10n.t("Ignore This Warning"),
      detail: vscode.l10n.t("Only for this file and reason in this workspace. Indexing will still retry it."),
      run: () => service.setIgnored(file, !restore) });
  }
  if (file.reason !== "binary") options.push({ label: vscode.l10n.t("Open File"), run: () => vscode.window.showTextDocument(uri) });
  options.push({ label: vscode.l10n.t("Copy File Path"), run: () => vscode.env.clipboard.writeText(uri.fsPath) });
  if (!options.some(o => o.label === vscode.l10n.t("Check Index Exclusions"))) setting(vscode.l10n.t("Check Index Exclusions"), "cInsight.builtin.exclude");
  options.push({ label: vscode.l10n.t("Show C Insight Log"), run: () => service.showLog() });
  const choice = await vscode.window.showQuickPick(options, {
    title: reasonLabel(file.reason) + " · " + vscode.workspace.asRelativePath(uri), placeHolder: advice(file.reason),
  });
  if (choice && scope === indexScopeId() && service.status.available && service.status.skipRevision === action.revision) await choice.run();
}
