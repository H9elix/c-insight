import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { COMMANDS } from "../ids";
import { logger } from "../diagnostics/logger";
import { previewPalette, type PreviewColorScheme } from "../views/previewColors";
import { workspaceSettingsFile } from "./guidedSetting";
import { editorColorRules } from "./editorColorRules";
import { editColorSettings, managedSemanticCount, semanticKey, shadowedUserRules, syncSetting, syntaxKey, type ColorBackup } from "./editorColorSettings";

const stateKey = "editorColorSync.v1";
interface Session {
  target: string;
  backup: ColorBackup;
  /** Present only for a lease on the active profile's shared rules. */
  userLease?: string;
  shadowed?: boolean;
  mismatchShown?: boolean;
  semanticWarningShown?: boolean;
}

const enabled = () => vscode.workspace.getConfiguration().get(syncSetting) === true;
const pathLabel = (file: vscode.Uri) => file.scheme === "file" || userSettings(file) ? file.fsPath : file.toString(true);

function userSettings(uri: vscode.Uri): boolean {
  return uri.scheme === "vscode-userdata" && uri.path.endsWith("/settings.json") && !uri.query && !uri.fragment;
}

// Let VS Code resolve the profile on the client, including in WSL and SSH.
// Never derive a user settings path from the extension host's home directory.
async function profileFile(): Promise<vscode.Uri> {
  await vscode.commands.executeCommand("workbench.action.openSettingsJson");
  for (let i = 0; i < 20; i++) {
    const file = vscode.window.activeTextEditor?.document.uri;
    if (file && userSettings(file)) return file;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error("profile");
}

async function chooseTarget(workspace: vscode.Uri, shared?: Session, current?: Session): Promise<vscode.Uri | undefined> {
  const choice = await vscode.window.showQuickPick([
    {
      label: vscode.l10n.t("This Workspace Only"),
      description: pathLabel(workspace),
      detail: vscode.l10n.t("Temporarily override matching workspace rules. Turn sync off before uninstalling to restore them. Manual edits are kept."),
      target: "workspace",
    },
    {
      label: vscode.l10n.t("User Settings"),
      description: vscode.l10n.t("Also applies to other projects"),
      detail: vscode.l10n.t("Open the current VS Code profile's settings to confirm the shared C/C++ rules. The sync switch stays independent."),
      target: "user",
    },
    { label: vscode.l10n.t("Cancel"), target: "cancel" },
  ], {
    title: vscode.l10n.t("C Insight: Sync Code Preview Colors to Editor"),
    placeHolder: "editor.semanticTokenColorCustomizations + editor.tokenColorCustomizations",
    ignoreFocusOut: true,
  });
  if (choice?.target !== "user") return choice?.target === "workspace" ? workspace : undefined;
  if (current?.userLease) return vscode.Uri.parse(current.target);
  const file = await profileFile();
  if (shared && shared.target !== file.toString()) throw Error("profile");
  const confirm = await vscode.window.showQuickPick([
    {
      label: shared ? vscode.l10n.t("Take Over Shared Editor Colors") : vscode.l10n.t("Write Editor Colors to User Settings"),
      description: file.fsPath,
      detail: shared
        ? vscode.l10n.t("Another workspace controls these colors. Take over automatic updates and keep the original backup.")
        : vscode.l10n.t("This workspace's preview colors will affect other projects. Only this workspace will update them. Turn off sync before uninstalling."),
      accept: true,
    },
    { label: vscode.l10n.t("Cancel"), accept: false },
  ], { title: vscode.l10n.t("C Insight: Confirm User Settings"), ignoreFocusOut: true });
  return confirm?.accept ? file : undefined;
}

async function confirmMove(previous: Session, file: vscode.Uri): Promise<boolean> {
  const choice = await vscode.window.showQuickPick([
    {
      label: vscode.l10n.t("Restore the previous rules, then change destination"),
      description: pathLabel(file),
      detail: vscode.l10n.t("Restore only unchanged rules in {path}. Keep manual edits.", { path: pathLabel(vscode.Uri.parse(previous.target)) }),
      move: true,
    },
    { label: vscode.l10n.t("Cancel"), move: false },
  ], { title: vscode.l10n.t("C Insight: Change Color Destination"), ignoreFocusOut: true });
  return choice?.move === true;
}

async function readDocument(file: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  try {
    await vscode.workspace.fs.stat(file);
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound" && !vscode.workspace.workspaceFile && !userSettings(file)) return;
    throw error;
  }
  const doc = await vscode.workspace.openTextDocument(file);
  if (doc.isDirty) throw Error("dirty");
  return doc;
}

export function colorBrightnessMismatch(scheme: PreviewColorScheme): boolean {
  const kind = vscode.window.activeColorTheme.kind;
  const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  return scheme !== "theme" && light !== (scheme === "fixed-light");
}

function notify(session: Session, scheme: PreviewColorScheme) {
  if (!session.mismatchShown && colorBrightnessMismatch(scheme)) {
    session.mismatchShown = true;
    void vscode.window.showWarningMessage(vscode.l10n.t("C Insight: Preview and editor have different background brightness. Original preview text colors are used and may be hard to read."));
  }
  const disabled = ["c", "cpp"].some(languageId =>
    vscode.workspace.getConfiguration("editor", { languageId }).get("semanticHighlighting.enabled") === false);
  if (!session.semanticWarningShown && disabled) {
    session.semanticWarningShown = true;
    const open = vscode.l10n.t("Open Settings");
    void vscode.window.showInformationMessage(vscode.l10n.t("C Insight: Semantic highlighting is off for C or C++. Definitions and variable scopes may not have distinct colors."), open)
      .then(action => { if (action === open) void vscode.commands.executeCommand("workbench.action.openSettings", "editor.semanticHighlighting.enabled"); });
  }
}

function warnIfShadowed(session: Session, rules: ReturnType<typeof editorColorRules>) {
  const config = vscode.workspace.getConfiguration();
  const shadowed = shadowedUserRules(rules,
    config.inspect(semanticKey)?.workspaceValue, config.inspect(syntaxKey)?.workspaceValue);
  if (shadowed && !session.shadowed) {
    const open = vscode.l10n.t("Open Workspace Settings");
    const change = vscode.l10n.t("Change Color Destination…");
    void vscode.window.showWarningMessage(vscode.l10n.t("C Insight: Workspace color rules take precedence over some User rules. Review the workspace overrides or sync to this workspace instead."), change, open)
      .then(action => {
        if (action === open) void vscode.commands.executeCommand("workbench.action.openWorkspaceSettingsFile");
        if (action === change) void vscode.commands.executeCommand(COMMANDS.SYNC_PREVIEW_COLORS);
      });
  }
  session.shadowed = shadowed;
}

export interface EditorColorSync {
  readonly onDidChange: vscode.Event<void>;
  snapshot(): {
    enabled: boolean;
    paused?: string;
    backup?: {
      target: vscode.Uri;
      path: string;
      user: boolean;
      owned: boolean;
      shadowed: boolean;
      semantic: number;
      syntax: number;
      exceptions: readonly string[];
    };
  };
}

export function registerEditorColorSync(context: vscode.ExtensionContext): EditorColorSync {
  const state = context.workspaceState;
  const session = () => state.get<Session>(stateKey);
  const shared = () => context.globalState.get<Session>(stateKey);
  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  let disposed = false;
  let declined = false;
  let paused: string | undefined;
  const changes = new vscode.EventEmitter<void>();

  function snapshot(): ReturnType<EditorColorSync["snapshot"]> {
    const local = session();
    const profile = shared();
    const owned = !!local && (!local.userLease || local.userLease === profile?.userLease);
    const current = owned ? local : profile;
    const status = { enabled: enabled(), paused };
    if (!current) return status;
    const target = vscode.Uri.parse(current.target);
    return { ...status, backup: {
      target, path: pathLabel(target), user: !!current.userLease, owned,
      shadowed: owned && !!current.shadowed,
      semantic: managedSemanticCount(current.backup), syntax: current.backup.syntax.length,
      exceptions: [...current.backup.exceptions],
    } };
  }

  async function synchronize(command?: "enable" | "restore" | "release"): Promise<void> {
    let previous = session();
    const active = command ? command === "enable" : enabled();
    if (!active) declined = false;
    if (!command && ((!active && !previous) || (active && declined))) return;
    const workspace = workspaceSettingsFile();
    if (!workspace || !vscode.workspace.isTrusted || vscode.workspace.fs.isWritableFileSystem(workspace.scheme) === false) {
      paused = vscode.l10n.t("C Insight: Open a trusted, saved, writable workspace to sync or restore editor colors.");
      if (command) void vscode.window.showWarningMessage(paused);
      return;
    }
    const priorUser = shared();
    if (previous?.userLease && previous.userLease !== priorUser?.userLease) {
      // A different window took over the profile. Never replay this window's
      // old backup, even when its own effective switch is later disabled.
      await state.update(stateKey, undefined);
      paused = undefined;
      declined = true;
      if (command) void vscode.window.showWarningMessage(vscode.l10n.t("C Insight: Another workspace took over User colors. Shared rules were not changed. Run Sync again to choose a destination."));
      return;
    }
    if (!active && !previous && !enabled()) return;
    if (!previous && !command && priorUser && vscode.workspace.getConfiguration().inspect(syncSetting)?.workspaceValue === undefined) return;
    const file = active && (!previous || command === "enable")
      ? await chooseTarget(workspace, priorUser, previous)
      : previous ? vscode.Uri.parse(previous.target) : workspace;
    if (!file) {
      declined = !previous;
      return;
    }
    declined = false;
    const target = file.toString();
    const user = userSettings(file);
    if (!user && workspace.toString() !== target) throw Error("target");
    if (user && priorUser && priorUser.target !== target) throw Error("profile");
    const moving = previous && previous.target !== target;
    if (previous && moving && !await confirmMove(previous, file)) return;
    if (user && !moving && previous && !previous.userLease) throw Error("target");
    const config = vscode.workspace.getConfiguration("cInsight.codePreview");
    const palette = previewPalette(config.get("colorScheme"), config.get("tokenColors"));
    const inherited = vscode.workspace.getConfiguration().inspect<Record<string, { textMateRules?: unknown[] }>>(syntaxKey)
      ?.globalValue?.["[*]"]?.textMateRules;
    const document = await readDocument(file);
    const version = document?.version;
    const source = document?.getText() ?? "{}\n";
    const desired = active ? editorColorRules(palette) : undefined;
    const toggle = command && command !== "release" && active !== enabled() ? active : undefined;
    // If the command also needs to toggle the switch, check both files
    // before writing either. A manually enabled switch needs no second file.
    const switchDoc = user && toggle !== undefined ? await readDocument(workspace) : undefined;
    const switchVersion = switchDoc?.version;
    if (switchDoc) editColorSettings(switchDoc.getText(), !!vscode.workspace.workspaceFile, undefined);
    const backup = previous && !moving ? previous.backup : user ? priorUser?.backup : undefined;
    const changed = editColorSettings(source, !user && !!vscode.workspace.workspaceFile, desired,
      backup, user ? undefined : toggle, !user && !!inherited?.length, user);
    if (moving) {
      await synchronize("release");
      if (session()) throw Error("changed");
      previous = undefined;
    }
    const next: Session = { ...previous, target, backup: changed.backup };
    if (user) next.userLease ??= randomUUID();
    const validate = () => {
      if (disposed || workspaceSettingsFile()?.toString() !== workspace.toString() || !vscode.workspace.isTrusted ||
        switchDoc?.isDirty || switchDoc?.version !== switchVersion ||
        document?.isDirty || document?.version !== version || (!command && enabled() !== active)) throw Error("changed");
      if (user && shared()?.userLease !== priorUser?.userLease) throw Error("changed");
    };
    validate();
    if (source !== changed.text) {
      // Journal the original values before changing the settings file.
      if (active) await state.update(stateKey, next);
      const edit = new vscode.WorkspaceEdit();
      if (document) {
        edit.replace(file, new vscode.Range(document.positionAt(0), document.positionAt(source.length)), changed.text);
      } else {
        edit.createFile(file, { overwrite: false, contents: Buffer.from(changed.text) });
      }
      try {
        validate();
        if (!(await vscode.workspace.applyEdit(edit))) throw Error("edit");
      } catch (error) {
        if (active) await state.update(stateKey, previous);
        throw error;
      }
      if (document && (document.getText() !== changed.text || (document.isDirty && !await document.save()))) throw Error("save");
    }
    if (active) notify(next, palette.scheme);
    if (user && desired) warnIfShadowed(next, desired);
    if (user) {
      if (shared()?.userLease !== priorUser?.userLease) throw Error("changed");
      await context.globalState.update(stateKey, active ? next : undefined);
    }
    await state.update(stateKey, active ? next : undefined);
    // Choosing the destination of native rules must not promote the
    // extension's switch or palette to a profile-wide preference.
    if (user && toggle !== undefined) {
      try {
        if (switchDoc?.isDirty || switchDoc?.version !== switchVersion ||
          workspaceSettingsFile()?.toString() !== workspace.toString()) throw Error("changed");
        await vscode.workspace.getConfiguration().update(syncSetting, toggle, vscode.ConfigurationTarget.Workspace);
      } catch (error) {
        // Don't leave new shared rules behind if the project could not
        // enable syncing. The guarded release still respects manual edits.
        if (active && !enabled()) await synchronize("release");
        throw error;
      }
    }
    paused = undefined;
    if (command !== "release" && (command || (active && !previous) || !active)) {
      const message = active
        ? vscode.l10n.t("C Insight: Editor color sync enabled. {path}", { path: pathLabel(file) })
        : vscode.l10n.t("C Insight: Editor color sync disabled. Manual edits were kept. {path}", { path: pathLabel(file) });
      const open = vscode.l10n.t("Open Settings (JSON)");
      void vscode.window.showInformationMessage(message, vscode.l10n.t("OK"), open)
        .then(item => { if (item === open) void vscode.window.showTextDocument(file); });
    }
  }

  function enqueue(command?: "enable" | "restore") {
    clearTimeout(timer);
    queue = queue.then(() => synchronize(command)).catch(error => {
      logger.error("EditorColors", "Could not apply editor color rules", error);
      const message = error.message === "profile"
        ? vscode.l10n.t("C Insight: Could not verify the active User settings file. No editor rules were changed.")
        : error.message === "inheritedWildcard"
        ? vscode.l10n.t("C Insight: Sync paused to avoid hiding inherited [*] TextMate rules. Move them to the ordinary textMateRules list before retrying.")
        : vscode.l10n.t("C Insight: Editor color sync paused. Check the settings files for unsaved edits, invalid or duplicate entries, then retry sync or restore.");
      paused = message;
      void vscode.window.showWarningMessage(message);
    }).finally(() => { if (!disposed) changes.fire(); });
    return queue;
  }

  function schedule() {
    clearTimeout(timer);
    if (enabled() || session()) timer = setTimeout(() => { void enqueue(); }, 250);
    else declined = false;
  }
  context.subscriptions.push(
    changes,
    vscode.commands.registerCommand(COMMANDS.SYNC_PREVIEW_COLORS, () => enqueue("enable")),
    vscode.commands.registerCommand(COMMANDS.RESTORE_EDITOR_COLORS, () => enqueue("restore")),
    vscode.workspace.onDidChangeConfiguration(event => {
      if ([syncSetting, "cInsight.codePreview.colorScheme", "cInsight.codePreview.tokenColors", "editor.semanticHighlighting.enabled", syntaxKey, semanticKey]
        .some(key => event.affectsConfiguration(key))) schedule();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(schedule),
    vscode.window.onDidChangeActiveColorTheme(schedule),
    { dispose() { disposed = true; clearTimeout(timer); } },
  );
  schedule();
  return { snapshot, onDidChange: changes.event };
}
