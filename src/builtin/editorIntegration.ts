import * as vscode from "vscode";
import { activeProviderConflicts, LLVM_CLANGD_EXTENSION_ID, MICROSOFT_CPP_EXTENSION_ID } from "../analysis/providerConflictModel";

export function editorConflicts(): string[] {
  const llvm = !!vscode.extensions.getExtension(LLVM_CLANGD_EXTENSION_ID)?.isActive;
  const cpp = !!vscode.extensions.getExtension(MICROSOFT_CPP_EXTENSION_ID)?.isActive;
  if (!llvm && !cpp) return [];
  // Workspace symbol providers have no document selector. Pause the whole set
  // if a competing language service is enabled in any root.
  const roots = vscode.workspace.workspaceFolders?.map(folder => folder.uri) ?? [];
  const conflicts = new Set<string>();
  for (const resource of roots.length ? roots : [undefined]) {
    for (const id of activeProviderConflicts({
      engine: "builtin", llvmClangdActive: llvm, microsoftCppActive: cpp,
      llvmClangdEnabled: vscode.workspace.getConfiguration("clangd", resource).get("enable", true),
      microsoftIntelliSenseEngine: vscode.workspace.getConfiguration("C_Cpp", resource).get("intelliSenseEngine", "default"),
    })) conflicts.add(id);
  }
  return [...conflicts].sort();
}

/** A suspended provider set never leaks its pending answers into a later registration. */
export function manageEditorProviders(
  register: (active: () => boolean) => vscode.Disposable[],
  changed: (conflicts: string[]) => void,
  detect = editorConflicts,
): vscode.Disposable {
  let registration: vscode.Disposable | undefined;
  let disposed = false, epoch = 0, previous = "";
  let timer: NodeJS.Timeout | undefined;
  const refresh = () => {
    if (disposed) return;
    const conflicts = detect();
    const key = conflicts.join("|");
    if (key !== previous) {
      previous = key;
      epoch++;
      registration?.dispose();
      registration = undefined;
      changed(conflicts);
    }
    if (!key && !registration) {
      const current = epoch;
      registration = vscode.Disposable.from(...register(() => {
        if (disposed || current !== epoch) return false;
        // Extension activation can occur after onDidChange. Recheck at request
        // boundaries without starting either external extension ourselves.
        if (detect().length) { queueMicrotask(refresh); return false; }
        return true;
      }));
    }
  };
  const rescan = () => {
    refresh();
    clearTimeout(timer);
    timer = setTimeout(refresh, 750);
  };
  const subscriptions = vscode.Disposable.from(
    vscode.extensions.onDidChange(rescan),
    vscode.window.onDidChangeActiveTextEditor(rescan),
    vscode.workspace.onDidChangeWorkspaceFolders(rescan),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("C_Cpp.intelliSenseEngine") || event.affectsConfiguration("clangd.enable")) rescan();
    }),
  );
  rescan();
  return new vscode.Disposable(() => {
    disposed = true; clearTimeout(timer); subscriptions.dispose(); registration?.dispose();
  });
}
