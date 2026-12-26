import * as vscode from "vscode";
import { COMMANDS } from "../ids";
import { logger } from "../diagnostics/logger";
import { previewPalette, type PreviewColorScheme } from "../views/previewColors";
import { workspaceSettingsFile } from "./guidedSetting";
import { editorColorRules } from "./editorColorRules";
import { editColorSettings, syncSetting, syntaxKey, type ColorBackup } from "./editorColorSettings";

const stateKey = "editorColorSync.v1";
interface Session {
  target: string;
  backup: ColorBackup;
  mismatchShown?: boolean;
  semanticWarningShown?: boolean;
}

const enabled = () => vscode.workspace.getConfiguration().get(syncSetting) === true;
const pathLabel = (file: vscode.Uri) => file.scheme === "file" ? file.fsPath : file.toString(true);

async function confirm(file: vscode.Uri): Promise<boolean> {
  const choice = await vscode.window.showQuickPick([
    {
      label: vscode.l10n.t("Sync C/C++ text colors, bold and italic in this workspace"),
      description: pathLabel(file),
      detail: vscode.l10n.t("Temporarily override matching workspace rules. Turn sync off before uninstalling to restore them. Manual edits are kept."),
      accept: true,
    },
    { label: vscode.l10n.t("Cancel"), accept: false },
  ], {
    title: vscode.l10n.t("C Insight: Sync Code Preview Colors to Editor"),
    placeHolder: "editor.semanticTokenColorCustomizations + editor.tokenColorCustomizations",
    ignoreFocusOut: true,
  });
  return choice?.accept === true;
}

async function readDocument(file: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  try {
    await vscode.workspace.fs.stat(file);
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound" && !vscode.workspace.workspaceFile) return;
    throw error;
  }
  const doc = await vscode.workspace.openTextDocument(file);
  if (doc.isDirty) throw Error("dirty");
  return doc;
}

function notify(session: Session, scheme: PreviewColorScheme) {
  const kind = vscode.window.activeColorTheme.kind;
  const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  if (!session.mismatchShown && scheme !== "theme" && light !== (scheme === "fixed-light")) {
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

export function registerEditorColorSync(context: vscode.ExtensionContext): void {
  const state = context.workspaceState;
  const session = () => state.get<Session>(stateKey);
  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  let disposed = false;
  let declined = false;

  async function synchronize(command?: "enable" | "restore") {
    const previous = session();
    const active = command ? command === "enable" : enabled();
    if (!active) declined = false;
    if (!command && ((!active && !previous) || (active && declined))) return;
    const file = workspaceSettingsFile();
    if (!file || !vscode.workspace.isTrusted || vscode.workspace.fs.isWritableFileSystem(file.scheme) === false) {
      if (command) void vscode.window.showWarningMessage(vscode.l10n.t("C Insight: Open a trusted, saved, writable workspace to sync or restore editor colors."));
      return;
    }
    const target = file.toString();
    if (previous && previous.target !== target) throw Error("target");
    if (active && !previous && !(await confirm(file))) {
      declined = true;
      return;
    }
    declined = false;
    if (!active && !previous && !enabled()) return;
    const config = vscode.workspace.getConfiguration("cInsight.codePreview");
    const palette = previewPalette(config.get("colorScheme"), config.get("tokenColors"));
    const inherited = vscode.workspace.getConfiguration().inspect<Record<string, { textMateRules?: unknown[] }>>(syntaxKey)
      ?.globalValue?.["[*]"]?.textMateRules;
    const document = await readDocument(file);
    const version = document?.version;
    const source = document?.getText() ?? "{}\n";
    const changed = editColorSettings(source, !!vscode.workspace.workspaceFile, active ? editorColorRules(palette) : undefined,
      previous?.backup, command ? active : undefined, !!inherited?.length);
    const next: Session = { ...previous, target, backup: changed.backup };
    const validate = () => {
      if (disposed || workspaceSettingsFile()?.toString() !== target || !vscode.workspace.isTrusted ||
        document?.isDirty || document?.version !== version || (!command && enabled() !== active)) throw Error("changed");
    };
    validate();
    if (source !== changed.text) {
      // Journal the original values before changing the settings file. All
      // three settings are part of a single version-checked workspace edit.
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
    await state.update(stateKey, active ? next : undefined);
    if (command || (active && !previous) || !active) {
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
      logger.error("EditorColors", "Could not apply workspace color rules", error);
      const message = error.message === "inheritedWildcard"
        ? vscode.l10n.t("C Insight: Sync paused to avoid hiding inherited [*] TextMate rules. Move them to the ordinary textMateRules list before retrying.")
        : vscode.l10n.t("C Insight: Editor color sync paused. Check the workspace settings for unsaved edits, invalid or duplicate entries, then retry the sync or restore command.");
      void vscode.window.showWarningMessage(message);
    });
    return queue;
  }

  function schedule() {
    clearTimeout(timer);
    if (enabled() || session()) timer = setTimeout(() => { void enqueue(); }, 250);
    else declined = false;
  }
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMANDS.SYNC_PREVIEW_COLORS, () => enqueue("enable")),
    vscode.commands.registerCommand(COMMANDS.RESTORE_EDITOR_COLORS, () => enqueue("restore")),
    vscode.workspace.onDidChangeConfiguration(event => {
      if ([syncSetting, "cInsight.codePreview.colorScheme", "cInsight.codePreview.tokenColors", "editor.semanticHighlighting.enabled"]
        .some(key => event.affectsConfiguration(key))) schedule();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(schedule),
    vscode.window.onDidChangeActiveColorTheme(schedule),
    { dispose() { disposed = true; clearTimeout(timer); } },
  );
  schedule();
}
