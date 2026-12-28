import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AnalysisService } from "../../../src/analysis/analysisService";
import { EmbeddedView } from "../../../src/combined/embeddedView";
import { NavigationHistoryExplorer } from "../../../src/history/navigationHistoryExplorer";
import { CodePreviewProvider } from "../../../src/views/codePreviewProvider";

/** Exercise the actual click coordinates, scroll measurement and arrow buttons. */
export async function verifyPreviewHistoryBrowser(): Promise<void> {
  const lines = Array.from({length: 260}, () => "");
  lines[31] = "void start(void) {";
  lines[38] = "            Timer clock; // " + "wide ".repeat(200);
  lines[39] = "}";
  lines[207] = "struct Timer {};";
  const source = await vscode.workspace.openTextDocument({language: "c", content: lines.join("\n")});
  const at = (line: number, column: number) => ({uri: source.uri, range: new vscode.Range(line, column, line, column + 5)});
  const history = new NavigationHistoryExplorer();
  let queries = 0;
  const preview = new CodePreviewProvider({
    awaitingEngine: true,
    definition: async (_uri: vscode.Uri, position: vscode.Position) => {
      queries++;
      assert.equal(position.line, 38);
      assert.equal(source.getText(source.getWordRangeAtPosition(position)), "Timer");
      return [at(207, 7)];
    },
  } as unknown as AnalysisService, history);
  const panel = vscode.window.createWebviewPanel("cInsight.previewVisit", "Preview visits", vscode.ViewColumn.One, {enableScripts: true});
  const checks: Array<{line: number; top: number; left: number; word: string; back: boolean; forward: boolean}> = [];
  const probe = `
    window.addEventListener('message', event => {
      if (event.data?.type !== 'previewHistory') return;
      const target = codeContainer.querySelector('.target');
      const line = Number(target.dataset.line);
      if (line === 31) {
        const code = codeContainer.querySelector('code[data-line="38"]');
        codeContainer.scrollTop = code.offsetTop - codeContainer.querySelector('.line').offsetTop - 42;
        codeContainer.scrollLeft = 36;
        const rect = code.getBoundingClientRect();
        const x = rect.left + 14 * rect.width / code.textContent.length, y = rect.top + rect.height / 2;
        document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('click', {bubbles:true,clientX:x,clientY:y}));
      }
      vscode.postMessage({type:'visitCheck',line,top:codeContainer.scrollTop,left:codeContainer.scrollLeft,
        word:target.querySelector('mark')?.textContent,back:!document.querySelector('[data-action="back"]').disabled,
        forward:!document.querySelector('[data-action="forward"]').disabled});
    });
    window.addEventListener('message', event => {
      if(event.data?.type==='visitMove')document.querySelector('[data-action="'+event.data.direction+'"]').click();
    });
  `;
  const view = {
    visible: true, onDidChangeVisibility: panel.onDidChangeViewState, onDidDispose: panel.onDidDispose,
    webview: {options: {}, onDidReceiveMessage: panel.webview.onDidReceiveMessage,
      postMessage: (message: unknown) => panel.webview.postMessage(message),
      set html(value: string) { panel.webview.html = value.replace("</script>", probe + "</script>"); }},
  };
  panel.webview.onDidReceiveMessage(message => { if (message.type === "visitCheck") checks.push(message); });
  const waitFor = async (line: number) => {
    const end = Date.now() + 10000;
    while (checks.at(-1)?.line !== line && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(checks.at(-1)?.line, line, JSON.stringify(checks));
    return checks.at(-1)!;
  };
  try {
    preview.resolveWebviewView(view as unknown as vscode.WebviewView);
    preview.beginContextUpdate(1, true);
    await preview.showContextLocation(at(31, 5), "definition", "start", 1);
    assert((await waitFor(207)).back);
    await panel.webview.postMessage({type: "visitMove", direction: "back"});
    const returned = await waitFor(38);
    assert.equal(returned.word, "Timer");
    assert(!returned.back && returned.forward);
    assert(checks[0].top > 0 && checks[0].left > 0);
    assert(Math.abs(checks[0].top - returned.top) <= 1);
    assert.equal(returned.left, checks[0].left);
    await panel.webview.postMessage({type: "visitMove", direction: "forward"});
    assert(!(await waitFor(207)).forward);
    assert.equal(queries, 1);
    assert.equal(history.sessionState().entries.length, 2);
    console.log("CI-REG-076: Webview click on line 39, Back, highlight, both scroll offsets and Forward passed.");
  } finally {
    preview.dispose(); history.dispose(); panel.dispose();
  }
}

// CI-REG-076: use the active engine for the definition, and explicitly control the
// order in which independently rendered documents acknowledge being shown.
export async function verifyPreviewHistory(
  document: vscode.TextDocument, initialLine: number, clicked: vscode.Position, word: string,
): Promise<void> {
  const runtime = await vscode.commands.executeCommand<{analysis: AnalysisService}>("cInsight.test.builtinRuntime");
  assert(runtime);
  const history = new NavigationHistoryExplorer();
  const preview = new CodePreviewProvider(runtime.analysis, history);
  const parent = {webview: {cspSource: "vscode-webview://test"}} as vscode.WebviewView;
  const messages: Array<{type: string; back?: boolean; forward?: boolean}> = [];
  const surface = () => {
    const view = new EmbeddedView("cInsight.preview", parent, "Preview", () => undefined, async message => {
      messages.push(message as typeof messages[number]);
      return true;
    });
    view.setVisible(true);
    return view;
  };
  const root = surface(), child = surface();
  const renderId = (view: EmbeddedView) => {
    const match = /const renderId = (\d+);/.exec(view.webview.html);
    assert(match, "Expected a successful source render");
    return Number(match[1]);
  };
  const ready = (view: EmbeddedView) => view.webview.receiveMessage({type: "previewReady", renderId: renderId(view)});
  const at = (line: number) => ({uri: document.uri, range: new vscode.Range(line, 0, line, 3)});
  const original = vscode.window.activeTextEditor?.selection.active;
  const entries = () => history.sessionState().entries;
  try {
    preview.resolveWebviewView(root);
    preview.createPresentation(child);
    preview.beginContextUpdate(1, true);
    await preview.showContextLocation(at(initialLine), "definition", "source", 1);
    assert.equal(entries().length, 0);
    const oldId = renderId(root);
    ready(child); ready(root);
    assert.equal(entries().length, 1);
    assert.equal(history.current?.visit, "automatic");
    const editorOnly = history.record(at(0), "reference", "open", "editor");
    const scroll = {anchorLine: initialLine, anchorOffset: 2, scrollLeft: 45};
    child.webview.receiveMessage({type: "previewDefinition", renderId: renderId(child), ...scroll,
      line: clicked.line, character: clicked.character});
    const deadline = Date.now() + 15000;
    while (renderId(root) === oldId && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.notEqual(renderId(root), oldId, "The engine did not return a definition");
    assert.equal(history.current?.returnPoint, undefined, "Do not change the origin before the target is displayed");
    root.webview.receiveMessage({type: "previewReady", renderId: oldId});
    assert.equal(entries().length, 2);
    ready(root); ready(child);
    assert.equal(entries().length, 3);
    assert.equal(entries()[0].returnPoint?.title, word);
    assert.equal(history.current?.title, word);
    assert(history.canBack);
    const target = preview.sessionState()!;
    const saved = JSON.parse(JSON.stringify(history.sessionState()));
    history.clear();
    assert(!history.canBack);
    assert.equal(messages.filter(item => item.type === "previewHistory").at(-1)?.back, false);
    history.restoreSession(saved);
    await preview.restoreSession(target);
    ready(root); ready(child);
    assert.equal(entries().length, 3);
    await preview.moveHistory(-1);
    ready(child); ready(root);
    const returned = preview.sessionState()!;
    assert.equal(returned.range.start.line, clicked.line);
    assert.equal(returned.range.start.character, document.getWordRangeAtPosition(clicked)!.start.character);
    assert.equal(returned.title, word);
    assert.equal(returned.mode, "reference");
    assert(root.webview.html.includes('"scrollLeft":45'));
    assert.equal(history.canBack, false, "Neither the starting line nor an editor-only action is an extra stop");
    assert(history.canForward);
    await preview.moveHistory(1);
    ready(root);
    assert.deepEqual(preview.sessionState(), target);
    assert.deepEqual(vscode.window.activeTextEditor?.selection.active, original);
    assert.equal(entries().length, 3);
    await preview.showHistoryEntry(entries()[0]);
    ready(root);
    assert(history.canForward);
    await preview.showHistoryEntry(editorOnly);
    ready(root);
    assert.equal(history.current?.visit, "manual");
    assert.equal(history.canForward, false);
    assert.equal(entries().length, 3);
    root.setVisible(false); child.setVisible(false);
    await preview.showLocation(at(clicked.line), "reference", "hidden");
    assert.equal(entries().length, 3);
    child.setVisible(true);
    const until = Date.now() + 15000;
    const previous = renderId(child);
    while (renderId(child) === previous && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
    ready(child);
    assert.equal(entries().length, 4);
    console.log("PREVIEW_HISTORY: " + runtime.analysis.analysisEngine + " confirmed source, click, scroll, replay and hidden visits.");
  } finally {
    child.dispose(); root.dispose(); preview.dispose(); history.dispose();
  }
}
