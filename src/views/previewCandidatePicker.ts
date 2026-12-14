import * as vscode from "vscode";
import type { LocationResult } from "../models/types";
import { symbolKindIconId } from "../symbols/symbolPresentation";
import { bareSymbolName, candidateGroups, PreviewCandidates, type PreviewCandidate, type PreviewOrigin } from "./previewCandidates";

export function previewOrigin(uri: vscode.Uri, position: vscode.Position, fallback?: string): PreviewOrigin {
  const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
  const range = document?.getWordRangeAtPosition(position);
  const name = bareSymbolName(document && range ? document.getText(range) : "") || bareSymbolName(fallback ?? "");
  return {uri, position, name, version: document?.version};
}

interface CandidateItem extends vscode.QuickPickItem {
  row?: PreviewCandidate;
}

export interface CandidateChoice {
  row: PreviewCandidate;
  open: boolean;
}

/** No source is read on active-item or filter changes. Only acceptance navigates. */
export function pickCandidate(
  initial: PreviewCandidates,
  current: LocationResult,
  token: vscode.CancellationToken,
  load?: () => Promise<PreviewCandidates>,
  picker = vscode.window.createQuickPick<CandidateItem>(),
): Promise<CandidateChoice | undefined> {
  const labels = {
    definition: vscode.l10n.t("Candidate definitions"),
    declaration: vscode.l10n.t("Declarations"),
    workspace: vscode.l10n.t("Other symbols with this name in the workspace"),
  };
  const open = {iconPath: new vscode.ThemeIcon("go-to-file"), tooltip: vscode.l10n.t("Open in editor")};
  picker.title = vscode.l10n.t("Code Preview");
  picker.placeholder = vscode.l10n.t("Filter by name, scope or file path");
  picker.matchOnDescription = true;
  picker.matchOnDetail = true;
  picker.keepScrollPosition = true;
  const publish = (list: PreviewCandidates) => {
    const active = picker.activeItems[0]?.row?.location;
    const selected = list.find(current);
    const focus = active ? list.find(active) : picker.value ? undefined : selected;
    const items: CandidateItem[] = [];
    for (const group of candidateGroups) {
      if (!list.groups[group].length) continue;
      items.push({label: labels[group], kind: vscode.QuickPickItemKind.Separator});
      for (const row of list.groups[group]) {
        const {symbol, location} = row;
        const path = symbol?.path ?? vscode.workspace.asRelativePath(location.uri);
        const name = symbol?.name ?? list.origin.name;
        const scope = symbol?.container;
        const qualified = scope && bareSymbolName(scope) === list.origin.name
          ? scope : scope && !name.includes("::") ? scope.replace(/::$/, "") + "::" + name : name;
        const icon = symbol ? symbolKindIconId(symbol.kind) : "symbol-misc";
        items.push({
          row,
          label: `${row === selected ? "$(check) " : ""}$(${icon}) ${qualified || labels[group]}`,
          description: `${path}:${location.range.start.line + 1}`,
          buttons: [open],
        });
      }
    }
    picker.items = items;
    const focusItem = focus && items.find(item => item.row === focus);
    if (focusItem) picker.activeItems = [focusItem];
  };
  return new Promise(resolve => {
    let done = false;
    const finish = (row?: PreviewCandidate, open = false) => {
      if (done) return;
      done = true;
      picker.dispose();
      cancel.dispose();
      resolve(row ? {row, open} : undefined);
    };
    const cancel = token.onCancellationRequested(() => finish());
    picker.onDidHide(() => finish());
    picker.onDidAccept(() => {
      const row = (picker.selectedItems[0] ?? picker.activeItems[0])?.row;
      if (row) finish(row);
    });
    picker.onDidTriggerItemButton(event => finish(event.item.row, true));
    publish(initial);
    picker.busy = !!load;
    picker.show();
    if (load) void load().then(list => {
      if (!done) publish(list);
    }).catch(() => {
      if (!done) picker.title = vscode.l10n.t("Some candidates could not be loaded. Reopen the list to retry.");
    }).finally(() => {
      if (!done) picker.busy = false;
    });
  });
}
