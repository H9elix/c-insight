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
  /** Pick the scope first, then confirm an editable numeric suggestion. */
  numberInput?: {
    title: string;
    prompt: string;
    validateInput: (text: string) => string | undefined;
  };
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

function scopeName(inspected?: { workspaceValue?: Value; globalValue?: Value }): string {
  if (inspected?.workspaceValue !== undefined) return vscode.l10n.t("Workspace");
  if (inspected?.globalValue !== undefined) return vscode.env.remoteName ? vscode.l10n.t("User / Remote") : vscode.l10n.t("User");
  return vscode.l10n.t("Default");
}

/** Keep the result beside the inputs. Dismissing it must not delay index updates. */
function showLimitResult(title: string, entry: string, target: Destination, detail: string): void {
  const open = { label: vscode.l10n.t("Open Settings (JSON)"), description: target.file && pathLabel(target.file) };
  const done = { label: vscode.l10n.t("Done"), description: entry, detail };
  void Promise.resolve(vscode.window.showQuickPick<vscode.QuickPickItem>([done, open], { title }))
    .then(async choice => { if (choice === open) await openSettings(target); })
    .catch(error => vscode.window.showErrorMessage(String(error)));
}

export async function saveGuidedSetting(change: SettingChange): Promise<{ effective: boolean } | undefined> {
  const { key, resource, impact, numberInput } = change;
  let value = change.value;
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
    if (numberInput && previous !== undefined) {
      row.description = [format(previous), row.description].filter(Boolean).join(" · ");
    } else if (previous !== undefined && previous !== before) {
      row.description = `${format(previous)} → ${format(value)} · ${row.description ?? ""}`;
    }
    const override = row.target === vscode.ConfigurationTarget.WorkspaceFolder ? undefined
      : inspected?.workspaceFolderValue ?? (row.target === vscode.ConfigurationTarget.Global ? inspected?.workspaceValue : undefined);
    row.detail = override !== undefined && (numberInput || override !== value)
      ? vscode.l10n.t("Overridden here: {value} stays in effect.", { value: format(override) }) + " " + impact
      : impact;
  }
  const choice = await vscode.window.showQuickPick(rows, numberInput ? {
    title: `${numberInput.title} · ${scopeName(inspected)}: ${format(before)}`,
    placeHolder: vscode.l10n.t("Choose where to save. Next, enter the new limit."),
  } : {
    title: `C Insight · ${key}: ${format(before)} → ${format(value)}`,
    placeHolder: vscode.l10n.t("Select where to save. Enter to apply, Esc to cancel."),
  });
  if (!choice) return;
  if (numberInput) {
    const text = await vscode.window.showInputBox({
      ...numberInput, title: `${choice.label} · ${numberInput.title}`,
      prompt: [numberInput.prompt, choice.detail, vscode.l10n.t("Enter to save, Esc to cancel.")].join(" "),
      value: String(value),
    });
    if (text === undefined || numberInput.validateInput(text)) return;
    value = Number(text);
  }
  const selected = field(choice.target);
  if (identity !== settingsIdentity() || (change.valid && !change.valid())) {
    if (numberInput) void vscode.window.showWarningMessage(vscode.l10n.t("Index context changed. Reopen Project Diagnostics and try again."));
    return;
  }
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
  const entry = `"${key}": ${JSON.stringify(value)}`;
  if (numberInput) {
    const actual = vscode.l10n.t("Effective here: {value} ({source})", {
      value: format(current), source: scopeName(config().inspect<Value>(name)),
    });
    const title = !verified ? vscode.l10n.t("Could not verify the saved value. Check the settings file.")
      : choice.target === vscode.ConfigurationTarget.Global ? vscode.l10n.t("Saved to User Settings")
      : vscode.l10n.t("Saved to Workspace Settings");
    const override = verified && !effective ? vscode.l10n.t("Overridden here: {value} stays in effect.", { value: format(current) }) : "";
    showLimitResult(`${title} · ${actual}`, entry, choice, [override, impact].filter(Boolean).join(" "));
    return { effective };
  }
  const open = vscode.l10n.t("Open Settings (JSON)");
  const reload = vscode.l10n.t("Reload Window");
  const target = choice.file ? pathLabel(choice.file) : choice.label;
  const receipt = vscode.l10n.t("C Insight · {target} · {entry}", { target, entry });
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
