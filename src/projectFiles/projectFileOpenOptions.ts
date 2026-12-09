import * as vscode from "vscode";

/** Applies only to explicit opens from Project Files, using the target file's scope. */
export function projectFileOpenOptions(uri: vscode.Uri): vscode.TextDocumentShowOptions {
  return {
    preview: !vscode.workspace.getConfiguration("cInsight.projectFiles", uri).get<boolean>("persistentOpen", true),
    preserveFocus: false,
  };
}
