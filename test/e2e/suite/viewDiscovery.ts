import assert from "node:assert/strict";
import * as vscode from "vscode";

interface DiscoveryState {
  registered: string[]; visible: string[]; noticeAttempted: boolean; pickerOpen: boolean;
  activeEntry?: {action: string; viewId?: string; slot?: number};
}
const state = async () => (await vscode.commands.executeCommand<DiscoveryState>("cInsight.test.viewDiscoveryState"))!;
const submitted = async () => (await vscode.commands.executeCommand<{scheduler: {submitted: number}}>("cInsight.test.navigationState"))!.scheduler.submitted;
async function wait(predicate: () => Promise<boolean>, message: string): Promise<void> {
  const until = Date.now() + 15000;
  while (Date.now() < until) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`${message}: ${JSON.stringify(await state())}`);
}

async function choose(query: string, predicate: (entry: DiscoveryState["activeEntry"]) => boolean, accept: boolean): Promise<void> {
  let settled = false;
  const opening = Promise.resolve(vscode.commands.executeCommand("cInsight.openView")).finally(() => { settled = true; });
  const picker = async () => {
    const current = await state();
    assert(!settled, `View picker closed before selecting ${query}: ${JSON.stringify(current)}`);
    return current;
  };
  try {
    await wait(async () => { const value = await picker(); return value.pickerOpen && Boolean(value.activeEntry); }, `View picker did not become interactive for ${query}`);
    // `type` targets an editor, not the native Quick Input textbox. Exercise the
    // native picker's selection commands; typed filtering remains a manual check.
    for (let index = 0; index < 24; index++) {
      const entry = (await picker()).activeEntry;
      if (predicate(entry)) break;
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
      await wait(async () => {
        const next = await picker();
        return next.pickerOpen && !!next.activeEntry && JSON.stringify(next.activeEntry) !== JSON.stringify(entry);
      }, `Picker selection did not advance toward ${query}`);
    }
    assert(predicate((await picker()).activeEntry), `Picker did not list ${query}`);
    await vscode.commands.executeCommand(accept ? "workbench.action.acceptSelectedQuickOpenItem" : "workbench.action.closeQuickOpen");
    await opening;
  } finally {
    if ((await state()).pickerOpen) await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await opening;
  }
}

export async function verifyViewPickerCancellation(): Promise<void> {
  const before = await state(), count = await submitted();
  assert.equal(before.registered.length, 20, "All sixteen independent views and four native slots must be observed");
  await choose("Project Files", entry => entry?.viewId === "cInsight.projectFiles", false);
  const after = await state();
  assert.deepEqual(after.visible.sort(), before.visible.sort(), "Browsing and cancelling must not open a pane");
  assert.equal(after.noticeAttempted, before.noticeAttempted, "Picker visibility alone must not trigger the first-view notice");
  assert.equal(await submitted(), count, "Browsing and cancelling must not submit analysis requests");
}

export async function verifyViewPickerOpening(): Promise<void> {
  // Several views can already be visible before the previous focus command
  // reaches the webview. Leave the container before driving a fresh Quick Pick.
  for (const [label, id] of [["Callers", "cInsight.callers"], ["Combined View 2", "cInsight.combined2"], ["Navigation History", "cInsight.history"]]) {
    await vscode.commands.executeCommand("workbench.view.explorer");
    await wait(async () => (await state()).visible.length === 0, `C Insight views still visible before selecting ${label}`);
    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    await choose(label, entry => entry?.viewId === id, true);
    await wait(async () => (await state()).visible.includes(id), `${label} did not become visible after selection`);
    console.log(`VIEW_PICKER: ${id} hidden -> selected -> visible`);
  }
  assert((await state()).noticeAttempted, "A visible C Insight pane must trigger the once-only guide");
  console.log(`View discovery native picker, cancellation, exact native focus and first-view observation passed (VS Code ${vscode.version}).`);
}
