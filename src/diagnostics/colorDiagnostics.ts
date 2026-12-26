import * as vscode from "vscode";
import type { AnalysisEngine } from "../analysis/analysisEngine";
import { colorBrightnessMismatch, type EditorColorSync } from "../configuration/editorColorSync";
import { syncSetting } from "../configuration/editorColorSettings";
import { saveGuidedSetting } from "../configuration/guidedSetting";
import { COMMANDS, INTERNAL_COMMANDS } from "../ids";
import type { CodePreviewProvider, PreviewColorResult } from "../views/codePreviewProvider";
import { builtinPreviewTimeout, PREVIEW_TOKEN_TYPES, previewPalette, type PreviewColorScheme } from "../views/previewColors";
import type { MutableTreeProvider, TreeNode } from "../views/treeNode";

type SyncStatus = ReturnType<EditorColorSync["snapshot"]>;
type ColorAction = "scheme" | "semantic" | "timeout" | "target";
const previewKey = "cInsight.codePreview";
const editorHighlighting = "editor.semanticHighlighting.enabled";

function presets(): Record<PreviewColorScheme, string> {
  return {
    theme: vscode.l10n.t("Follow Theme"),
    "fixed-dark": vscode.l10n.t("Fixed Dark"),
    "fixed-light": vscode.l10n.t("Fixed Light"),
    "source-dark": vscode.l10n.t("Source Dark"),
  };
}

function toggle(value: boolean): string {
  return value ? vscode.l10n.t("Enabled") : vscode.l10n.t("Disabled");
}

function editorGroup(sync: SyncStatus, scheme: PreviewColorScheme): TreeNode {
  const { backup, paused, enabled } = sync;
  const state = paused ? vscode.l10n.t("Paused")
    : backup && !backup.owned ? vscode.l10n.t("Managed by another workspace")
    : backup ? enabled ? vscode.l10n.t("Following preview") : vscode.l10n.t("Restore pending")
    : enabled ? vscode.l10n.t("Choose a destination") : toggle(false);
  const children = [row(vscode.l10n.t("Color theme"), vscode.workspace.getConfiguration("workbench").get("colorTheme", ""), "color-mode")];
  for (const languageId of ["c", "cpp"]) {
    const value = vscode.workspace.getConfiguration("editor", { languageId }).get("semanticHighlighting.enabled");
    children.push(row(vscode.l10n.t("{language} semantic highlighting", { language: languageId === "c" ? "C" : "C++" }),
      typeof value === "boolean" ? toggle(value) : vscode.l10n.t("Controlled by theme"), value === false ? "warning" : "info"));
  }
  children.push(row(vscode.l10n.t("Color sync switch"), toggle(enabled)),
    row(vscode.l10n.t("Sync status"), state, paused || (backup && !backup.owned) ? "warning" : "sync"));
  if (backup) {
    children.push(row(vscode.l10n.t("Color destination"), (backup.user ? vscode.l10n.t("User Settings") :
      vscode.l10n.t("Workspace")) + " · " + backup.path, "file-code"));
    if (backup.shadowed) children.push(row(vscode.l10n.t("Workspace overrides"), vscode.l10n.t("Some User colors are overridden"), "warning"),
      action(vscode.l10n.t("Open Workspace Settings"), "workbench.action.openWorkspaceSettingsFile"));
    if (backup.owned && enabled && colorBrightnessMismatch(scheme)) {
      children.push(row(vscode.l10n.t("Different background brightness"), vscode.l10n.t("Check text contrast or switch presets"), "warning"));
    }
  }
  if (paused) children.push(row(vscode.l10n.t("Sync paused"), paused, "warning"));
  children.push(action(vscode.l10n.t("Configure Editor Highlighting…"), "workbench.action.openSettings", "@id:" + editorHighlighting),
    action(vscode.l10n.t("Sync Code Preview Colors to Editor…"), COMMANDS.SYNC_PREVIEW_COLORS));
  if (backup) children.push(action(vscode.l10n.t("Open Destination Settings (JSON)"), INTERNAL_COMMANDS.COLOR_ACTION, "target"));
  return group("editor", vscode.l10n.t("Editor"), "edit", children);
}

function row(label: string, description: string, icon = "info"): TreeNode {
  return { label, description, tooltip: description || label, icon: icon === "warning"
    ? new vscode.ThemeIcon(icon, new vscode.ThemeColor("editorWarning.foreground")) : new vscode.ThemeIcon(icon) };
}

function action(label: string, command: string, ...args: string[]): TreeNode {
  return { ...row(label, "", "arrow-right"), command: { command, title: label, arguments: args } };
}

function group(id: string, label: string, icon: string, children: TreeNode[], collapsed = false): TreeNode {
  const node: TreeNode = {
    id: "cInsight.colors." + id, label, children, icon: new vscode.ThemeIcon(icon),
    collapsibleState: collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
  };
  for (const child of children) child.parent = node;
  return node;
}

function lastPreview(result?: PreviewColorResult): TreeNode[] {
  const label = vscode.l10n.t("Last preview");
  if (!result) return [row(label, vscode.l10n.t("No preview yet"))];
  const mode = result.semantic
    ? result.syntax ? vscode.l10n.t("Syntax + semantic") : vscode.l10n.t("Semantic highlighting")
    : result.syntax ? vscode.l10n.t("Syntax highlighting") : vscode.l10n.t("Lexical highlighting");
  const reasons = {
    disabled: vscode.l10n.t("Preview semantic highlighting is off"),
    notReady: vscode.l10n.t("Built-in Index not ready"),
    timeout: vscode.l10n.t("Semantic token request timed out"),
    failed: vscode.l10n.t("Semantic token request failed"),
    decode: vscode.l10n.t("Could not decode semantic tokens"),
    empty: vscode.l10n.t("No semantic tokens for this range"),
    noMatch: vscode.l10n.t("No applicable semantic tokens in this range"),
    unavailable: vscode.l10n.t("Semantic information unavailable"),
  };
  const details = [row(label, mode, "symbol-color")];
  const why = [result.reason && reasons[result.reason], result.syntaxUnavailable && vscode.l10n.t("TextMate syntax unavailable")].filter(Boolean);
  if (why.length) details.push(row(vscode.l10n.t("Fallback reason"), why.join(" · ")));
  return details;
}

function previewGroup(config: vscode.WorkspaceConfiguration, palette: ReturnType<typeof previewPalette>, engine: AnalysisEngine, result?: PreviewColorResult): TreeNode {
  const timeout = config.get("semanticTokenTimeout", 1500);
  const effective = engine === "builtin" ? builtinPreviewTimeout(timeout) : timeout;
  const active = config.get("semanticHighlighting", true);
  const invalid = palette.invalidTokens.map(key => key === "unknown token" ? vscode.l10n.t("Unknown category") : key);
  return group("preview", vscode.l10n.t("Code Preview"), "preview", [
    row(vscode.l10n.t("Color preset"), presets()[palette.scheme], "paintcan"),
    row(vscode.l10n.t("Custom colors"), palette.customized.size + " / " + PREVIEW_TOKEN_TYPES.length),
    ...(invalid.length ? [row(vscode.l10n.t("Invalid custom colors"), invalid.join(", "), "warning")] : []),
    row(vscode.l10n.t("Semantic highlighting"), toggle(active)),
    ...lastPreview(result),
    row(vscode.l10n.t("Semantic timeout"), effective === timeout ? timeout + " ms"
      : vscode.l10n.t("{value} ms (Built-in Index: {effective} ms)", { value: timeout, effective })),
    action(vscode.l10n.t("Switch Color Preset…"), INTERNAL_COMMANDS.COLOR_ACTION, "scheme"),
    action(vscode.l10n.t("Edit Custom Colors…"), "workbench.action.openSettings", "@id:cInsight.codePreview.tokenColors"),
    action(vscode.l10n.t("Configure Preview Highlighting…"), INTERNAL_COMMANDS.COLOR_ACTION, "semantic"),
    action(vscode.l10n.t("Adjust Semantic Timeout…"), INTERNAL_COMMANDS.COLOR_ACTION, "timeout"),
  ]);
}

function backupGroup({ backup }: SyncStatus): TreeNode {
  const children = [row(vscode.l10n.t("Original rule backup"),
    !backup ? vscode.l10n.t("No backup") : backup.owned ? vscode.l10n.t("Saved") : vscode.l10n.t("Managed by another workspace"))];
  if (backup) {
    const label = vscode.l10n.t("Preserved manual edits");
    const edited = backup.exceptions.length
      ? group("exceptions", label, "edit", backup.exceptions.map(key => row(key, "", "symbol-color")), true)
      : row(label, "0");
    edited.description = String(backup.exceptions.length);
    children.push(row(vscode.l10n.t("Managed semantic rules"), String(backup.semantic)),
      row(vscode.l10n.t("Managed TextMate rules"), String(backup.syntax)), edited);
    if (backup.owned) children.push(action(vscode.l10n.t("Restore Original Editor Colors"), COMMANDS.RESTORE_EDITOR_COLORS));
  }
  return group("backup", vscode.l10n.t("Color Backup and Restore"), "history", children);
}

async function runColorAction(kind: ColorAction, sync: EditorColorSync, engine: AnalysisEngine): Promise<void> {
  const config = vscode.workspace.getConfiguration(previewKey);
  switch (kind) {
    case "target": {
      const backup = sync.snapshot().backup;
      if (backup) await vscode.window.showTextDocument(backup.target);
      return;
    }
    case "scheme": {
      const selected = config.get("colorScheme", "theme");
      const choice = await vscode.window.showQuickPick(Object.entries(presets()).map(([value, label]) => ({
        value, label, description: value, ...(selected === value ? { detail: vscode.l10n.t("Current preset") } : {}),
      })), { title: vscode.l10n.t("Switch Color Preset…") });
      if (!choice) return;
      const { backup, enabled } = sync.snapshot();
      await saveGuidedSetting({ key: previewKey + ".colorScheme", value: choice.value,
        impact: enabled && backup?.owned && backup.user
          ? vscode.l10n.t("Sync writes C/C++ colors to User settings, affecting other projects.")
          : vscode.l10n.t("Changes the preview and any editor colors following it.") });
      return;
    }
    case "semantic": {
      const choice = await vscode.window.showQuickPick([true, false].map(value => ({ label: toggle(value), value })),
        { title: vscode.l10n.t("Configure Preview Highlighting…") });
      if (choice) await saveGuidedSetting({ key: previewKey + ".semanticHighlighting", value: choice.value,
        impact: vscode.l10n.t("Only changes semantic highlighting in Code Preview.") });
      return;
    }
    case "timeout": {
      const title = vscode.l10n.t("Adjust Semantic Timeout…");
      const prompt = vscode.l10n.t("Enter a timeout from 100 to 10000 ms.");
      await saveGuidedSetting({ key: previewKey + ".semanticTokenTimeout", value: config.get("semanticTokenTimeout", 1500), unit: "ms",
        impact: engine === "builtin" ? vscode.l10n.t("Built-in Index waits at most 250 ms.") : vscode.l10n.t("Longer timeouts can delay the preview."),
        numberInput: { title, prompt, validateInput: text => /^\d+$/.test(text) && +text >= 100 && +text <= 10000 ? undefined : prompt } });
    }
  }
}

/** A stable diagnostics subtree, separate from project scans and exported reports. */
export function registerColorDiagnostics(
  context: vscode.ExtensionContext, sync: EditorColorSync, preview: CodePreviewProvider, engine: AnalysisEngine,
  provider: MutableTreeProvider,
): TreeNode {
  const root = group("root", vscode.l10n.t("Semantic Highlighting and Colors"), "symbol-color", [], true);
  let timer: NodeJS.Timeout | undefined;
  function refresh() {
    const config = vscode.workspace.getConfiguration(previewKey);
    const palette = previewPalette(config.get("colorScheme"), config.get("tokenColors"));
    const status = sync.snapshot();
    root.description = presets()[palette.scheme];
    root.children = [previewGroup(config, palette, engine, preview.colorResult), editorGroup(status, palette.scheme), backupGroup(status)];
    for (const child of root.children) child.parent = root;
    if (provider.getRoots().includes(root)) provider.refresh(root);
  }
  function schedule() {
    timer ??= setTimeout(() => { timer = undefined; refresh(); }, 60);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand(INTERNAL_COMMANDS.COLOR_ACTION, kind => runColorAction(kind, sync, engine)),
    preview.onDidChangeColorResult(schedule), sync.onDidChange(schedule),
    vscode.window.onDidChangeActiveColorTheme(schedule),
    vscode.window.onDidChangeWindowState(event => { if (event.focused) schedule(); }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if ([previewKey, syncSetting, editorHighlighting, "workbench.colorTheme"].some(key => event.affectsConfiguration(key))) schedule();
    }),
    { dispose: () => clearTimeout(timer) },
  );
  refresh();
  return root;
}
