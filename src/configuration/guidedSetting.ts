import * as vscode from "vscode";

type Value = string | number | boolean;
type Target = vscode.ConfigurationTarget;
interface Destination extends vscode.QuickPickItem {
  target: Target;
  file?: vscode.Uri;
}

interface SettingChange {
  key: string;
  value: Value;
  impact: string;
  resource?: vscode.Uri;
  valid?: () => boolean;
  beforeWrite?: () => void;
  reload?: boolean;
  unit?: string;
}

export function workspaceSettingsFile(): vscode.Uri | undefined {
  const workspace = vscode.workspace.workspaceFile;
  if (workspace) return workspace.scheme === "untitled" ? undefined : workspace;
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  return root && vscode.Uri.joinPath(root, ".vscode", "settings.json");
}

function pathLabel(uri: vscode.Uri): string {
  return uri.scheme === "file" ? uri.fsPath : uri.toString(true);
}

function destinations(change: SettingChange): Destination[] {
  const { Workspace, WorkspaceFolder, Global } = vscode.ConfigurationTarget;
  const { workspaceFolders, workspaceFile } = vscode.workspace;
  const rows: Destination[] = [];
  if (change.resource && (workspaceFolders?.length ?? 0) > 1) {
    const folder = vscode.workspace.getWorkspaceFolder(change.resource);
    if (folder) rows.push({ label: vscode.l10n.t("This Folder Only"), target: WorkspaceFolder,
      file: vscode.Uri.joinPath(folder.uri, ".vscode", "settings.json") });
  }
  if (workspaceFolders?.length || workspaceFile) {
    rows.push({ label: vscode.l10n.t("This Workspace Only"), target: Workspace, file: workspaceSettingsFile() });
  }
  // VS Code resolves the active profile and remote overrides. A desktop settings
  // path constructed from the extension host's home directory would be unreliable.
  rows.push({ label: vscode.l10n.t("Set as User Default"), target: Global,
    description: vscode.l10n.t("Also applies to other projects") });
  return rows;
}

function settingsIdentity(): string {
  return JSON.stringify([vscode.workspace.workspaceFile?.toString(), vscode.workspace.workspaceFolders?.map(f => f.uri.toString())]);
}

async function openSettings(choice: Destination): Promise<void> {
  if (choice.file) await vscode.window.showTextDocument(choice.file);
  else await vscode.commands.executeCommand(choice.target === vscode.ConfigurationTarget.Global
    ? "workbench.action.openSettingsJson" : "workbench.action.openWorkspaceSettingsFile");
}

/** One Quick Pick both previews the effects and confirms the destination. */
export async function saveGuidedSetting(change: SettingChange): Promise<{ effective: boolean } | undefined> {
  const { key, value, resource, impact } = change;
  const split = key.lastIndexOf(".");
  const name = key.slice(split + 1);
  const config = () => vscode.workspace.getConfiguration(key.slice(0, split), resource);
  const identity = settingsIdentity();
  const before = config().get<Value>(name);
  const inspected = config().inspect<Value>(name);
  const rows = destinations(change);
  const format = (v: Value | undefined) => JSON.stringify(v) + (change.unit ? " " + change.unit : "");
  const field = (target: Target) => target === vscode.ConfigurationTarget.Global ? "globalValue"
    : target === vscode.ConfigurationTarget.WorkspaceFolder ? "workspaceFolderValue" : "workspaceValue";
  for (const row of rows) {
    if (row.file) row.description = pathLabel(row.file);
    const previous = inspected?.[field(row.target)];
    if (previous !== undefined && previous !== before) {
      row.description = `${format(previous)} → ${format(value)} · ${row.description ?? ""}`;
    }
    const override = row.target === vscode.ConfigurationTarget.WorkspaceFolder ? undefined
      : inspected?.workspaceFolderValue ?? (row.target === vscode.ConfigurationTarget.Global ? inspected?.workspaceValue : undefined);
    row.detail = override !== undefined && override !== value
      ? vscode.l10n.t("Overridden here: {value} stays in effect.", { value: format(override) }) + " " + impact
      : impact;
  }
  const choice = await vscode.window.showQuickPick(rows, {
    title: `C Insight · ${key}: ${format(before)} → ${format(value)}`,
    placeHolder: vscode.l10n.t("Select where to save. Enter to apply, Esc to cancel."),
  });
  if (!choice || identity !== settingsIdentity() || (change.valid && !change.valid())) return;
  const selected = field(choice.target);
  if (before !== config().get<Value>(name) || inspected?.[selected] !== config().inspect<Value>(name)?.[selected]) {
    void vscode.window.showWarningMessage(vscode.l10n.t("This setting changed. Review the new value and try again."));
    return;
  }
  const saved = () => config().inspect<Value>(name)?.[selected] === value;
  if (!saved()) {
    let notify!: () => void;
    const changed = new Promise<void>(resolve => { notify = resolve; });
    const listener = vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(key, resource)) notify();
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      change.beforeWrite?.();
      await config().update(name, value, choice.target);
      if (!saved()) await Promise.race([changed, new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
    } finally { listener.dispose(); clearTimeout(timer); }
  }
  const verified = saved();
  const current = config().get<Value>(name);
  const effective = verified && current === value;
  const open = vscode.l10n.t("Open Settings (JSON)");
  const reload = vscode.l10n.t("Reload Window");
  const target = choice.file ? pathLabel(choice.file) : choice.label;
  const receipt = vscode.l10n.t("C Insight · {target} · {entry}", { target, entry: `"${key}": ${JSON.stringify(value)}` });
  const result = !verified ? vscode.l10n.t("Could not verify the saved value. Check the settings file.")
    : !effective ? vscode.l10n.t("Overridden here: {value} stays in effect.", { value: format(current) })
    : "";
  const message = [receipt, result, impact].filter(Boolean).join(" · ");
  const notice = effective
    ? vscode.window.showInformationMessage(message, ...(change.reload ? [reload, open] : [open]))
    : vscode.window.showWarningMessage(message, open);
  void Promise.resolve(notice).then(async action => {
    if (action === open) await openSettings(choice);
    if (action === reload) await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }).catch(error => vscode.window.showErrorMessage(String(error)));
  return { effective };
}
