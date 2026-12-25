import * as vscode from "vscode";
import * as path from "node:path";
import { access, constants, readFile, stat } from "node:fs/promises";
import { locateClangd } from "../clangd/clangdLocator";
import { COMMANDS } from "../ids";
import { saveGuidedSetting } from "../configuration/guidedSetting";

type PathSetting = "clangd.path" | "compileCommandsDir";

function validationMessage(error: unknown): string {
  const { code, path: file } = (error ?? {}) as NodeJS.ErrnoException;
  if (file && (code === "ENOENT" || code === "ENOTDIR")) {
    return vscode.l10n.t("File or directory not found: {path} ({code})", { path: file, code });
  }
  if (file && (code === "EACCES" || code === "EPERM")) {
    return vscode.l10n.t("Permission denied. Check access and executable permissions: {path} ({code})", { path: file, code });
  }
  if (error instanceof SyntaxError) return vscode.l10n.t("Invalid JSON in compile_commands.json. Check the file and try again.");
  return error instanceof Error ? error.message : String(error);
}

async function checkedPath(setting: PathSetting, input: string, root: string): Promise<string> {
  const raw = input.trim().replace(/^"(.*)"$/, "$1");
  if (!raw) throw new Error(vscode.l10n.t("Enter a path or browse for a file."));
  const file = path.resolve(root, raw);
  const info = await stat(file);
  if (setting === "clangd.path") {
    if (!info.isFile()) throw new Error(vscode.l10n.t("Select the clangd executable, not a directory."));
    await access(file, constants.X_OK);
    if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Requires workspace trust"));
    const installation = await locateClangd(file).catch(() => undefined);
    if (!installation || !/\bclangd\b/i.test(installation.version)) throw new Error(vscode.l10n.t("The selected executable did not report a clangd version."));
    return file;
  }
  const database = info.isDirectory() ? path.join(file, "compile_commands.json") : file;
  if (path.basename(database) !== "compile_commands.json") {
    throw new Error(vscode.l10n.t("C Insight: Select a file named compile_commands.json."));
  }
  if (!(await stat(database)).isFile()) throw new Error(vscode.l10n.t("Select compile_commands.json"));
  const entries: unknown = JSON.parse(await readFile(database, "utf8"));
  if (!Array.isArray(entries) || !entries.every(entry => entry && typeof entry.file === "string" &&
    typeof entry.directory === "string" && (typeof entry.command === "string" || Array.isArray(entry.arguments)))) {
    throw new Error(vscode.l10n.t("Expected an array of compile commands with file, directory and command or arguments."));
  }
  return path.dirname(database);
}

function requestPath(setting: PathSetting, root: vscode.Uri, value: string): Promise<string | undefined> {
  const clangd = setting === "clangd.path";
  const box = vscode.window.createInputBox();
  const title = clangd ? vscode.l10n.t("Set clangd Executable Path") : vscode.l10n.t("Select compile_commands.json");
  box.title = title;
  box.prompt = clangd
    ? vscode.l10n.t("Enter or browse for clangd. Enter checks --version before choosing where to save.")
    : vscode.l10n.t("Enter compile_commands.json or its directory, then choose where to save.");
  box.value = value;
  box.buttons = [{ iconPath: new vscode.ThemeIcon("folder-opened"), tooltip: vscode.l10n.t("Browse…") }];
  box.ignoreFocusOut = true;
  return new Promise(resolve => {
    let done = false, browsing = false;
    const finish = (result?: string) => {
      if (done) return;
      done = true;
      box.dispose();
      resolve(result);
    };
    box.onDidHide(() => { if (!browsing) finish(); });
    box.onDidChangeValue(() => { box.validationMessage = undefined; });
    box.onDidTriggerButton(async () => {
      if (browsing || box.busy) return;
      browsing = true;
      try {
        const selection = await vscode.window.showOpenDialog({
          title, defaultUri: root, canSelectFiles: true, canSelectMany: false, canSelectFolders: false,
          filters: clangd ? undefined : { JSON: ["json"] },
        });
        if (selection?.[0]) box.value = selection[0].fsPath;
      } catch (error) {
        box.validationMessage = validationMessage(error);
      } finally {
        browsing = false;
        box.show();
      }
    });
    box.onDidAccept(async () => {
      if (box.busy || browsing) return;
      box.busy = true;
      box.enabled = false;
      try {
        finish(await checkedPath(setting, box.value, root.fsPath));
      } catch (error) {
        if (done) return;
        box.validationMessage = validationMessage(error);
        box.enabled = true;
        box.busy = false;
      }
    });
    box.show();
  });
}

export async function setAnalysisPath(setting: PathSetting, automatic = false): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) {
    const open = vscode.l10n.t("Open Folder…");
    if (await vscode.window.showInformationMessage(vscode.l10n.t("Open a folder to save analysis paths in this workspace."), open) === open) {
      await vscode.commands.executeCommand("workbench.action.files.openFolder");
    }
    return;
  }
  const config = vscode.workspace.getConfiguration("cInsight");
  const current = config.get<string>(setting, "");
  const value = automatic ? "" : await requestPath(setting, root, current);
  if (value === undefined || root.toString() !== vscode.workspace.workspaceFolders?.[0]?.uri.toString()) return;
  if (value === current) {
    // A missing executable or database may have been restored at the same path.
    // No settings event will be sent in this case.
    await vscode.commands.executeCommand(COMMANDS.DIAGNOSTICS_REFRESH);
    if (!automatic && config.get<string>("engine", "clangd") === "clangd") {
      await vscode.commands.executeCommand(COMMANDS.RESTART_CLANGD);
    }
    return;
  }
  // The configuration listener owns the restart. Never start a second client here.
  await saveGuidedSetting({
    key: "cInsight." + setting, value,
    impact: setting === "clangd.path"
      ? vscode.l10n.t("Restarts managed clangd when active. The executable must be available on each extension host.")
      : vscode.l10n.t("Restarts managed clangd when active. A shared database may select the wrong platform in other projects."),
  });
}
