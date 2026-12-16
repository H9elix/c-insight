import * as vscode from "vscode";

export const MACRO_ENCODING_SETTING = "cInsight.clangd.macroEncodingFallback";

export async function enableMacroFallback(uri: vscode.Uri): Promise<void> {
  if (!vscode.workspace.getWorkspaceFolder(uri)) return;
  await vscode.workspace.getConfiguration("cInsight.clangd", uri).update("macroEncodingFallback", true,
    (vscode.workspace.workspaceFolders?.length ?? 0) > 1
      ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
}

export class MacroEncodingNotice {
  private shown = false;
  private disposed = false;
  constructor(private readonly context?: vscode.ExtensionContext) {}

  async show(uri: vscode.Uri): Promise<void> {
    if (this.disposed || this.shown || this.context?.workspaceState.get<boolean>("ignoredMacroEncodingFallbackNotice")) return;
    if (vscode.workspace.getConfiguration("cInsight.clangd", uri).get<boolean>("macroEncodingFallback", false)) return;
    this.shown = true;
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const enable = vscode.l10n.t("Enable for This Project");
    const settings = vscode.l10n.t("Open Settings");
    const ignore = vscode.l10n.t("Do Not Remind for This Workspace");
    const choice = await vscode.window.showWarningMessage(
      vscode.l10n.t("C Insight detected a macro-definition byte-offset mismatch in a GB-encoded file. clangd may omit references and callers. Macro encoding fallback adds compatibility queries and may affect performance."),
      ...(folder ? [enable] : []), settings, ignore,
    );
    if (this.disposed) return;
    if (choice === enable && folder) {
      try {
        await enableMacroFallback(uri);
      } catch {
        void vscode.window.showErrorMessage(vscode.l10n.t("C Insight could not enable macro encoding fallback. Open the project settings and enable cInsight.clangd.macroEncodingFallback manually."));
      }
    } else if (choice === settings) {
      await vscode.commands.executeCommand("workbench.action.openSettings", MACRO_ENCODING_SETTING);
    } else if (choice === ignore) {
      await this.context?.workspaceState.update("ignoredMacroEncodingFallbackNotice", true);
    }
  }
  dispose(): void { this.disposed = true; }
}
