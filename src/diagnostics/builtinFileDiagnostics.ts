import { basename } from "node:path";
import * as vscode from "vscode";
import type { AnalysisBackend } from "../builtin/builtinService";
import { actionableSkips, activeCount, ignoredCount, SKIP_PAGE_SIZE, type BuiltinIndexStats, type BuiltinSkippedFile, type BuiltinSkipReason, type SkipGroup, type SkipPage } from "../builtin/model";
import { INTERNAL_COMMANDS } from "../ids";
import { indexScopeId } from "../builtin/indexConsent";
import { budgetAdvice, fileException, increaseLimit, revokeException, type FileOption } from "./builtinLimitActions";
import { fileLimit, MiB, workspaceMaxMiB } from "../builtin/resourceLimits";
import type { TreeNode } from "../views/treeNode";

type Service = NonNullable<AnalysisBackend["indexDiagnostics"]>;
type FileAction = SkipPage & { uri: string };
const reasons: BuiltinSkipReason[] = ["budget", "size", "encoding", "read", "parse", "binary"];
export const SKIPS_ID = "builtin-skips";

export function skipSummary(stats: BuiltinIndexStats): string {
  const parts = reasons.filter(reason => activeCount(stats, reason))
    .map(reason => reasonLabel(reason) + ": " + activeCount(stats, reason));
  if (ignoredCount(stats)) parts.push(vscode.l10n.t("Ignored warnings") + ": " + ignoredCount(stats));
  return parts.join(" · ");
}

function reasonLabel(reason: BuiltinSkipReason): string {
  switch (reason) {
    case "size": return vscode.l10n.t("File exceeds the size limit");
    case "budget": return vscode.l10n.t("Model does not fit the index budget");
    case "encoding": return vscode.l10n.t("Cannot decode source text");
    case "read": return vscode.l10n.t("Cannot read file");
    case "parse": return vscode.l10n.t("Cannot parse source");
    case "binary": return vscode.l10n.t("Binary file");
  }
}

function advice(reason: BuiltinSkipReason): string {
  switch (reason) {
    case "size": return vscode.l10n.t("Raise the file size limit or exclude generated files.");
    case "budget": return vscode.l10n.t("Increase the index budget or exclude unneeded sources.");
    case "encoding": return vscode.l10n.t("Check files.encoding and encoding detection for this folder, then retry.");
    case "read": return vscode.l10n.t("Check that the file exists, is readable and is accessible on the extension host, then retry.");
    case "parse": return vscode.l10n.t("Check the source format and C Insight log, then retry.");
    case "binary": return vscode.l10n.t("Check whether this is a text source. Exclude binary data or restore the source and retry.");
  }
}

export function byteSize(value: number): string {
  if (value < 1024) return `${value} B`;
  return value < 1048576 ? `${(value / 1024).toFixed(2)} KiB` : `${(value / 1048576).toFixed(2)} MiB`;
}

export function modelUsage(stats: BuiltinIndexStats): string | undefined {
  if (!stats.maximumBytes) return undefined;
  const used = stats.modelBytes ?? 0;
  return vscode.l10n.t("{used} / {total} ({percent}%) · {remaining} remaining", {
    used: byteSize(used), total: byteSize(stats.maximumBytes), percent: Math.floor(100 * used / stats.maximumBytes),
    remaining: byteSize(Math.max(0, stats.maximumBytes - used)),
  });
}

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
  const usage = modelUsage(stats);
  const nodes: TreeNode[] = [];
  const budget = budgetAdvice(stats);
  if (usage) nodes.push({ id: "builtin-budget", label: vscode.l10n.t("Index model budget"), description: usage,
    icon: new vscode.ThemeIcon("database"), tooltip: [usage, budget].filter(Boolean).join("\n") });
  if (service && stats.available) {
    const add = (label: string, arg: string, description: string) => nodes.push({
      id: SKIPS_ID + ":fix:" + (arg === "exclude" ? "budget" : arg), label, description, tooltip: description, icon: new vscode.ThemeIcon("settings-gear"),
      command: { title: label, command: INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arguments: [arg] },
    });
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

export async function runBuiltinFileAction(service: Service, arg: unknown): Promise<void> {
  const scope = indexScopeId();
  if (arg === "limits") return revokeException(service);
  if (arg === "exclude") { await vscode.commands.executeCommand("workbench.action.openSettings", "cInsight.builtin.exclude"); return; }
  if (arg === "budget" || arg === "size") {
    if (service.status.available && service.status.skipReasons?.[arg]) {
      await increaseLimit(service, arg === "budget" ? "maximumIndexSize" : "maximumFileSize")?.run();
    }
    return;
  }
  if (arg === "ignored") {
    const rows = service.ignored.map(rule => ({
      label: vscode.workspace.asRelativePath(vscode.Uri.parse(rule.uri)), description: reasonLabel(rule.reason), rule,
    }));
    const choice = await vscode.window.showQuickPick(rows, { title: vscode.l10n.t("Select a file and reason to restore its warning") });
    if (choice && scope === indexScopeId()) await service.setIgnored(choice.rule, false);
    return;
  }
  const action = arg as FileAction;
  if (!action || (action.reason !== "ignored" && !reasons.includes(action.reason)) || !Number.isSafeInteger(action.offset) || action.offset < 0) return;
  const file = (await service.skipPage(action)).find(item => item.uri === action.uri);
  if (!file) return;
  const uri = vscode.Uri.parse(file.uri);
  const options: FileOption[] = [];
  const setting = (label: string, name: string) => options.push({ label, run: () => vscode.commands.executeCommand("workbench.action.openSettings", name) });
  if (file.reason === "encoding") setting(vscode.l10n.t("Check File Encoding"), "files.encoding");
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
