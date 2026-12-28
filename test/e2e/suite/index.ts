import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { verifyMacroCallerRepositoryRegressions } from "./macroCallerRegressions";
import { verifyEditorNavigationHistory } from "./editorNavigationRegressions";
import { verifyPreviewColors } from "./previewColorRegressions";
import { verifyPreviewHistory } from "./previewHistory";
import { verifyDocumentSymbolSearch } from "./documentSymbolSearch";
import { verifyFilterFirst } from "./filterFirst";

const extensionId = "H9elix.c-insight";

export async function run(): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("cInsight");
  const previousEngine = configuration.inspect<string>("engine")?.globalValue;
  await configuration.update(
    "engine",
    "clangd",
    vscode.ConfigurationTarget.Global,
  );
  try {
    await runClangdAcceptance();
  } finally {
    await configuration.update(
      "engine",
      previousEngine,
      vscode.ConfigurationTarget.Global,
    );
  }
}

async function runClangdAcceptance(): Promise<void> {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, `${extensionId} was not loaded in the Extension Host`);
  await extension.activate();

  const indexRuntime = await vscode.commands.executeCommand<{ views: { presentationFlags(): Record<string, boolean> } }>("cInsight.test.builtinRuntime");
  assert.ok(indexRuntime);
  assert.equal(indexRuntime.views.presentationFlags()["cInsight.clangdEngine"], true);
  assert.equal(indexRuntime.views.presentationFlags()["cInsight.builtinEngine"], false);
  assert.equal(await vscode.commands.executeCommand("cInsight.builtin.updateIndex"), false, "A hidden Built-in Index command must not mutate a running clangd engine");

  const uri = vscode.Uri.joinPath(
    vscode.workspace.workspaceFolders?.[0]?.uri ??
      assert.fail("The C++ fixture workspace was not opened"),
    "src",
    "calculator.cpp",
  );
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const callLine = document.lineAt(10).text;
  const addColumn = callLine.indexOf("add");
  assert.ok(addColumn >= 0, "Could not find the add call in the fixture");
  const position = new vscode.Position(10, addColumn + 1);

  // Exercise cursor-follow cancellation before waiting for the final symbol.
  // Large projects otherwise accumulate expensive stale reference/call queries.
  for (let index = 0; index < 1_000; index += 1) {
    const transient = new vscode.Position(
      index % document.lineCount,
      0,
    );
    editor.selection = new vscode.Selection(transient, transient);
  }
  editor.selection = new vscode.Selection(position, position);

  for (let index = 0; index < 100; index += 1) {
    await vscode.commands.executeCommand("cInsight.pinReferences");
    await vscode.commands.executeCommand("cInsight.unpinReferences");
    await vscode.commands.executeCommand("cInsight.pinCallHierarchy");
    await vscode.commands.executeCommand("cInsight.unpinCallHierarchy");
  }

  const definitions = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<
      Array<vscode.Location | vscode.LocationLink>
    >("vscode.executeDefinitionProvider", uri, position);
    return value && value.length > 0 ? value : undefined;
  }, "clangd did not return a definition for Calculator::add");

  const references = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeReferenceProvider",
      uri,
      position,
    );
    return value && value.length >= 2 ? value : undefined;
  }, "clangd did not return references for Calculator::add");

  const commands = await vscode.commands.getCommands(true);
  for (const command of [
    "cInsight.goToDefinition",
    "cInsight.findReferences",
    "cInsight.showIncomingCalls",
    "cInsight.callers.showExpandedTarget",
    "cInsight.showOutgoingCalls",
    "cInsight.previewLocation",
    "cInsight.activateTreeLocation",
    "cInsight.references.search",
    "cInsight.references.groupBy",
    "cInsight.references.scope",
    "cInsight.references.loadMore",
    "cInsight.references.exportJson",
    "cInsight.callers.expandToDepth",
    "cInsight.callees.expandToDepth",
    "cInsight.callHierarchy.stopExpansion",
    "cInsight.callers.search",
    "cInsight.callees.search",
    "cInsight.callers.exportJson",
    "cInsight.callees.exportJson",
    "cInsight.callers.findPath",
    "cInsight.callees.findPath",
    "cInsight.callers.exportMermaid",
    "cInsight.callees.exportMermaid",
    "cInsight.pinReferences",
    "cInsight.unpinReferences",
    "cInsight.pinCallHierarchy",
    "cInsight.unpinCallHierarchy",
    "cInsight.restoreProviderSettings",
    "cInsight.diagnostics.refresh",
    "cInsight.openProjectDiagnostics",
    "cInsight.history.filter",
    "cInsight.history.clear",
    "cInsight.bookmarks.addCurrent",
    "cInsight.bookmarks.add",
    "cInsight.bookmarks.rename",
    "cInsight.bookmarks.changeGroup",
    "cInsight.bookmarks.delete",
    "cInsight.bookmarks.refresh",
    "cInsight.bookmarks.search",
    "cInsight.bookmarks.clearSearch",
    "cInsight.bookmarks.sort",
    "cInsight.bookmarks.import",
    "cInsight.bookmarks.export",
    "cInsight.bookmarks.renameGroup",
    "cInsight.bookmarks.deleteGroup",
    "cInsight.session.restore",
    "cInsight.session.clear",
    "cInsight.typeHierarchy.showSupertypes",
    "cInsight.typeHierarchy.showSubtypes",
    "cInsight.supertypes.expandToDepth",
    "cInsight.subtypes.expandToDepth",
    "cInsight.typeHierarchy.stopExpansion",
    "cInsight.supertypes.search",
    "cInsight.subtypes.search",
    "cInsight.supertypes.exportText",
    "cInsight.supertypes.exportJson",
    "cInsight.supertypes.exportMermaid",
    "cInsight.subtypes.exportText",
    "cInsight.subtypes.exportJson",
    "cInsight.subtypes.exportMermaid",
    "cInsight.includeHierarchy.showIncludes",
    "cInsight.includeHierarchy.showIncludedBy",
    "cInsight.includes.expandToDepth",
    "cInsight.includedBy.expandToDepth",
    "cInsight.includes.stopExpansion",
    "cInsight.includedBy.stopExpansion",
    "cInsight.includes.search",
    "cInsight.includedBy.search",
    "cInsight.includes.exportText",
    "cInsight.includes.exportJson",
    "cInsight.includes.exportMermaid",
    "cInsight.includedBy.exportText",
    "cInsight.includedBy.exportJson",
    "cInsight.includedBy.exportMermaid",
    "cInsight.relationshipGraph.show",
    "cInsight.relationshipGraph.showFile",
    "cInsight.relationshipGraph.exportText",
    "cInsight.relationshipGraph.exportJson",
    "cInsight.relationshipGraph.exportMermaid",
    "cInsight.searchSymbols",
    "cInsight.symbolSearch.refresh",
    "cInsight.symbolSearch.clear",
    "cInsight.symbolSearch.groupBy",
    "cInsight.symbolSearch.filterKinds",
    "cInsight.diagnostics.showClangdLog",
    "cInsight.diagnostics.copyReport",
    "cInsight.diagnostics.exportText",
    "cInsight.diagnostics.exportJson",
    "cInsight.index.refresh",
    "cInsight.diagnostics.selectCompilationDatabase",
    "cInsight.diagnostics.clearCompilationDatabase",
  ]) {
    assert.ok(commands.includes(command), `${command} was not registered`);
  }

  await vscode.commands.executeCommand("workbench.view.extension.cInsight");
  await vscode.commands.executeCommand("cInsight.context.focus");
  const editProbeEditor = await vscode.window.showTextDocument(document);
  await verifyEditAwareCursorRefresh(document, editProbeEditor, position);
  await verifyPersistentSymbolSearch();
  await verifyPreferredDefinitionRoots();
  await verifyFlatCallOccurrences();
  await verifyMacroCallers();
  await verifyMacroCallerRepositoryRegressions();
  await verifyNonCallableMacroCallers();
  await verifyMemberCallerScope();
  const graphEditor = await vscode.window.showTextDocument(document);
  graphEditor.selection = new vscode.Selection(position, position);

  await vscode.commands.executeCommand("cInsight.relationshipGraph.show");
  await waitFor(
    async () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .some(
          (tab) =>
            tab.label.startsWith("Relationship Graph") &&
            tab.label.includes("add"),
        )
        ? true
        : undefined,
    "Relationship Graph did not open with Calculator::add as its call root",
  );

  const headerUri = vscode.Uri.joinPath(
    vscode.workspace.workspaceFolders![0].uri,
    "include",
    "calculator.hpp",
  );
  const header = await vscode.workspace.openTextDocument(headerUri);
  const headerEditor = await vscode.window.showTextDocument(header);
  const calculatorLine = header.lineAt(7).text;
  const calculatorColumn = calculatorLine.indexOf("Calculator");
  assert.ok(calculatorColumn >= 0, "Could not find Calculator type");
  const typePosition = new vscode.Position(7, calculatorColumn + 1);
  headerEditor.selection = new vscode.Selection(typePosition, typePosition);
  await vscode.commands.executeCommand("cInsight.relationshipGraph.show");
  await waitFor(
    async () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .some(
          (tab) =>
            tab.label.startsWith("Relationship Graph") &&
            tab.label.includes("Calculator"),
        )
        ? true
        : undefined,
    "Relationship Graph did not open with Calculator as its type root",
  );

  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("cInsight.relationshipGraph.showFile");
  await waitFor(
    async () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .some(
          (tab) =>
            tab.label.startsWith("Relationship Graph") &&
            tab.label.includes("calculator.cpp"),
        )
        ? true
        : undefined,
    "Relationship Graph did not open with calculator.cpp as its file root",
  );

  const firstDefinition = definitions[0];
  const definitionLocation =
    firstDefinition instanceof vscode.Location
      ? firstDefinition
      : new vscode.Location(
          firstDefinition.targetUri,
          firstDefinition.targetSelectionRange ??
            firstDefinition.targetRange,
        );
  const callLocation = new vscode.Location(
    uri,
    new vscode.Range(position, position),
  );
  assert.notEqual(
    definitionLocation.range.start.line,
    callLocation.range.start.line,
    "The fixture call site must differ from its definition",
  );
  const treeLocationNode = {
    id: "e2e-reference",
    label: "Calculator::add call",
    location: callLocation,
    previewMode: "reference",
    previewTitle: "Calculator::add call",
    contextValue: "referenceLocation",
  };
  const firstTreeActivation = vscode.commands.executeCommand(
    "cInsight.activateTreeLocation",
    treeLocationNode,
    "cInsight.symbols",
  );
  const secondTreeActivation = vscode.commands.executeCommand(
    "cInsight.activateTreeLocation",
    treeLocationNode,
    "cInsight.symbols",
  );
  await Promise.all([firstTreeActivation, secondTreeActivation]);
  assert.equal(
    vscode.window.activeTextEditor?.document.uri.toString(),
    callLocation.uri.toString(),
  );
  assert.equal(
    vscode.window.activeTextEditor?.selection.active.line,
    callLocation.range.start.line,
  );
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  const previewAfterTreeOpen = await vscode.commands.executeCommand<{
    uri: string;
    range: { start: { line: number } };
  }>("cInsight.test.previewState");
  assert.equal(previewAfterTreeOpen?.uri, callLocation.uri.toString());
  assert.equal(
    previewAfterTreeOpen?.range.start.line,
    callLocation.range.start.line,
    "Tree double-click unexpectedly refreshed Code Preview from the editor cursor",
  );
  await vscode.commands.executeCommand("cInsight.findReferences");
  await vscode.commands.executeCommand("cInsight.references.showAll");
  await vscode.commands.executeCommand("cInsight.references.clearSearch");
  await vscode.commands.executeCommand("cInsight.showOutgoingCalls");
  await vscode.commands.executeCommand("cInsight.pinReferences");
  await vscode.commands.executeCommand("cInsight.unpinReferences");
  await vscode.commands.executeCommand("cInsight.pinCallHierarchy");
  await vscode.commands.executeCommand("cInsight.unpinCallHierarchy");
  await vscode.commands.executeCommand("cInsight.callHierarchy.stopExpansion");

  assert.ok(references.length >= 2);
  await verifyPreviewHistory(document, 6, position, "add");
  await verifyEditorNavigationHistory();
  await verifyPreviewColors();
  await verifyDocumentSymbolSearch();
  await verifyFilterFirst();
}

interface SymbolSearchProbe {
  query: string;
  results: number;
  visibleResults: number;
  viewResolved: boolean;
  loading: boolean;
}

async function verifyEditAwareCursorRefresh(
  document: vscode.TextDocument,
  editor: vscode.TextEditor,
  position: vscode.Position,
): Promise<void> {
  editor.selection = new vscode.Selection(position, position);
  await waitForNavigationIdle();
  const original = document.getText();
  const insertionOffset = document.offsetAt(position);
  let typed = "";
  const timingBefore = await vscode.commands.executeCommand<RequestTimingProbe>(
    "cInsight.test.requestTiming",
  );
  const runtimeBefore = await vscode.commands.executeCommand<{
    counters: Record<string, number>;
  }>("cInsight.test.runtimeDiagnostics");

  for (const text of ["x", "y", "z"]) {
    // A Webview can finish loading/focusing during the idle wait or between
    // slow keystrokes. Restore focus immediately before every native input,
    // not before the wait; keep all query-count/edit-gate assertions intact.
    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), document.uri.toString());
    await vscode.commands.executeCommand("default:type", { text });
    typed += text;
    const expected = original.slice(0, insertionOffset) + typed +
      original.slice(insertionOffset);
    try {
      await waitFor(async () => document.getText() === expected ? true : undefined,
        `Slow typing '${typed}' did not reach the fixture editor`, 5_000);
    } catch (error) {
      throw new Error(`${String(error)}; active=${vscode.window.activeTextEditor?.document.uri}, caret=${JSON.stringify(editor.selection.active)}, changed=${document.getText() !== original}, line=${JSON.stringify(document.lineAt(position.line).text)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const timing = await vscode.commands.executeCommand<RequestTimingProbe>(
      "cInsight.test.requestTiming",
    );
    const runtime = await vscode.commands.executeCommand<{
      counters: Record<string, number>;
    }>("cInsight.test.runtimeDiagnostics");
    assert.equal(
      navigationRequestCount(timing),
      navigationRequestCount(timingBefore),
      `Slow typing '${text}' unexpectedly submitted a cursor-driven semantic query: methods=${JSON.stringify(navigationRequestDeltas(timingBefore, timing))}, counters=${JSON.stringify(runtime.counters)}`,
    );
  }
  const runtimeTyped = await vscode.commands.executeCommand<{
    counters: Record<string, number>;
  }>("cInsight.test.runtimeDiagnostics");
  assert.ok(
    counter(runtimeTyped, "navigation.editRefreshSuppressed") -
        counter(runtimeBefore, "navigation.editRefreshSuppressed") >= 3,
    `The slow text edits were not recognized by the cursor refresh gate: before=${JSON.stringify(runtimeBefore.counters)}, after=${JSON.stringify(runtimeTyped.counters)}`,
  );

  await vscode.commands.executeCommand("undo");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(document.getText(), original, "The edit-aware probe did not undo cleanly");
  const timingAfterUndo = await vscode.commands.executeCommand<RequestTimingProbe>(
    "cInsight.test.requestTiming",
  );
  const deliberateTarget = findPosition(
    document,
    "return add(value, sumTo",
    "sumTo",
  );
  editor.selection = new vscode.Selection(deliberateTarget, deliberateTarget);
  await waitFor(async () => {
    const timing = await vscode.commands.executeCommand<RequestTimingProbe>(
      "cInsight.test.requestTiming",
    );
    return navigationRequestCount(timing) >
        navigationRequestCount(timingAfterUndo)
      ? timing
      : undefined;
  }, "Deliberate cursor movement did not resume semantic navigation");
}

interface RequestTimingProbe {
  byMethod: Record<string, { measured: number }>;
}

function navigationRequestCount(timing: RequestTimingProbe): number {
  return navigationRequestMethods.reduce(
    (total, method) => total + (timing.byMethod[method]?.measured ?? 0),
    0,
  );
}

const navigationRequestMethods = [
    "textDocument/definition",
    "textDocument/declaration",
    "textDocument/hover",
    "textDocument/references",
    "textDocument/symbolInfo",
    "textDocument/prepareCallHierarchy",
] as const;

function navigationRequestDeltas(
  before: RequestTimingProbe,
  after: RequestTimingProbe,
): Record<string, number> {
  return Object.fromEntries(
    navigationRequestMethods.map((method) => [
      method,
      (after.byMethod[method]?.measured ?? 0) -
        (before.byMethod[method]?.measured ?? 0),
    ]),
  );
}

async function verifyPersistentSymbolSearch(): Promise<void> {
  await vscode.commands.executeCommand("cInsight.searchSymbols");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<SymbolSearchProbe>(
      "cInsight.test.symbolSearchState",
    );
    return state.viewResolved ? state : undefined;
  }, "The persistent Symbol Search webview did not resolve");
  await vscode.commands.executeCommand(
    "cInsight.test.symbolSearchQuery",
    "Calculator",
  );
  const searched = await waitFor(async () => {
    const state = await vscode.commands.executeCommand<SymbolSearchProbe>(
      "cInsight.test.symbolSearchState",
    );
    return !state.loading && state.query === "Calculator" &&
      state.visibleResults > 0
      ? state
      : undefined;
  }, "The persistent Symbol Search input did not produce workspace results");
  assert.ok(searched.results >= searched.visibleResults);
  await vscode.commands.executeCommand("cInsight.symbolSearch.clear");
  const cleared = await vscode.commands.executeCommand<SymbolSearchProbe>(
    "cInsight.test.symbolSearchState",
  );
  assert.equal(cleared.query, "");
  assert.equal(cleared.visibleResults, 0);
}

interface CallOccurrenceProbe {
  label: string;
  uri: string;
  line: number;
  character: number;
  depth: number;
  canonical: boolean;
  expandable: boolean;
  previewMode?: string;
  memberScope?: "same-variable" | "other-variable" | "unresolved-variable";
}

interface CallHierarchyProbe {
  pinned: boolean;
  incomingLabels: string[];
  incomingRoots: string[];
  outgoingRoots: string[];
  incomingRootLocations: LocationProbe[];
  outgoingRootLocations: LocationProbe[];
  incomingOccurrences: CallOccurrenceProbe[];
  outgoingOccurrences: CallOccurrenceProbe[];
  incomingDeclarations: LocationProbe[];
  incomingScopeHeadings: string[];
  incomingNavigationLabels: string[];
  session?: {
    uri: string;
    position: { line: number; character: number };
  };
}

interface LocationProbe {
  label: string;
  uri: string;
  line: number;
  character: number;
}

async function verifyPreferredDefinitionRoots(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri ??
    assert.fail("The C++ fixture workspace was not opened");
  const mainUri = vscode.Uri.joinPath(workspace, "src", "main.cpp");
  const definitionUri = vscode.Uri.joinPath(workspace, "src", "calculator.cpp");
  const declarationUri = vscode.Uri.joinPath(workspace, "include", "calculator.hpp");
  const document = await vscode.workspace.openTextDocument(mainUri);
  const editor = await vscode.window.showTextDocument(document);
  const call = findPosition(document, "return calculator.sumTo", "sumTo");
  const definitionDocument = await vscode.workspace.openTextDocument(definitionUri);
  const targetDefinition = findPosition(
    definitionDocument,
    "int Calculator::sumTo",
    "sumTo",
  );
  const declarationDocument = await vscode.workspace.openTextDocument(
    declarationUri,
  );
  const targetDeclaration = findPosition(
    declarationDocument,
    "int sumTo",
    "sumTo",
  );
  const callerDeclaration = findPosition(
    declarationDocument,
    "int calculate",
    "calculate",
  );
  editor.selection = new vscode.Selection(call, call);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");

  const state = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const incomingRoot = value.incomingRootLocations[0];
    const outgoingRoot = value.outgoingRootLocations[0];
    const declaration = value.incomingDeclarations.find((item) =>
      item.label.startsWith("sumTo ·"),
    );
    return incomingRoot?.uri === definitionUri.toString() &&
      incomingRoot.line === targetDefinition.line &&
      outgoingRoot?.uri === definitionUri.toString() &&
      outgoingRoot.line === targetDefinition.line &&
      declaration?.uri === declarationUri.toString() &&
      declaration.line === targetDeclaration.line
      ? value
      : undefined;
  }, "Definition-preferred roots or root declaration rows were not produced");
  assert.equal(state.incomingRootLocations[0].label, "sumTo");
  assert.equal(state.incomingDeclarations[0]?.label, "sumTo · Declaration");
  assert.ok(
    state.incomingNavigationLabels.every((label) =>
      !label.includes("· Definition")
    ),
  );

  const preview = await vscode.commands.executeCommand<{
    uri?: string;
    range?: { start: { line: number } };
  }>("cInsight.test.previewState");
  assert.equal(preview?.uri, definitionUri.toString());
  assert.equal(preview?.range?.start.line, targetDefinition.line);

  const activated = await vscode.commands.executeCommand<boolean>(
    "cInsight.test.activateCallerDeclaration",
    "sumTo",
  );
  assert.equal(activated, true);
  await waitFor(async () => {
    const current = await vscode.commands.executeCommand<{
      uri?: string;
      range?: { start: { line: number } };
    }>("cInsight.test.previewState");
    return current?.uri === declarationUri.toString() &&
      current.range?.start.line === targetDeclaration.line
      ? current
      : undefined;
  }, "Selecting the root declaration row did not preview its declaration");

  await vscode.commands.executeCommand(
    "cInsight.test.expandCallHierarchy",
    "incoming",
    2,
  );
  const nested = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const declaration = value.incomingDeclarations.find((item) =>
      item.label.startsWith("calculate ·"),
    );
    return declaration?.uri === declarationUri.toString() &&
      declaration.line === callerDeclaration.line
      ? value
      : undefined;
  }, "Expanding calculate did not add its independent declaration");
  assert.equal(
    nested.incomingDeclarations.filter((item) =>
      item.label.startsWith("calculate ·")
    ).length,
    1,
  );
  assert.ok(
    nested.incomingOccurrences.some((item) =>
      item.label === "calculate" && item.line === call.line
    ),
  );
}

async function verifySeparatedTreeInteraction(view: string, label: string, root: boolean): Promise<void> {
  interface Row {
    id: string; label: string; parent?: string; expandable: boolean;
    expanded: boolean; uri?: string; line?: number;
  }
  const rows = await vscode.commands.executeCommand<Row[]>("cInsight.test.resultTreeInteraction", view);
  const target = rows.find((row) => row.label === label && row.expandable && (!row.parent) === root);
  assert.ok(target, `No expandable ${label} result in ${view}`);
  for (const intent of ["preview", "open"]) {
    const after: Row[] = await vscode.commands.executeCommand<Row[]>("cInsight.test.resultTreeInteraction", view, {
      type: "activate", id: target.id, intent,
    });
    assert.equal(after.find((row) => row.id === target.id)?.expanded, target.expanded,
      `${view} ${intent} changed branch expansion`);
  }
  assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), target.uri);
  assert.equal(vscode.window.activeTextEditor?.selection.active.line, target.line);
  const afterArrow = await vscode.commands.executeCommand<Row[]>("cInsight.test.resultTreeInteraction", view, {
    type: "expand", id: target.id, expanded: !target.expanded,
  });
  assert.equal(afterArrow.find((row) => row.id === target.id)?.expanded, !target.expanded);
  await vscode.commands.executeCommand("cInsight.test.resultTreeInteraction", view, {
    type: "expand", id: target.id, expanded: target.expanded,
  });
}

async function verifyFlatCallOccurrences(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri ??
    assert.fail("The C++ fixture workspace was not opened");
  const uri = vscode.Uri.joinPath(workspace, "src", "call_sites.c");
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const reportDefinition = findPosition(document, "static void report", "report");
  const addDefinition = findPosition(document, "static int add", "add");
  const addStart = addDefinition.line;
  const mainStart = findPosition(document, "int main", "main").line;
  const reportCalls = Array.from({ length: document.lineCount }, (_, line) => ({
    line,
    text: document.lineAt(line).text,
  }))
    .filter(({ line, text }) => line !== reportDefinition.line && text.includes("report("))
    .map(({ line }) => line);
  const addCalls = reportCalls.filter((line) => line > addStart && line < mainStart);
  const mainCalls = reportCalls.filter((line) => line > mainStart);
  assert.equal(addCalls.length, 2);
  assert.equal(mainCalls.length, 3);

  editor.selection = new vscode.Selection(reportDefinition, reportDefinition);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    return state.incomingRoots.includes("report") ? state : undefined;
  }, "Callers did not prepare report as the root");
  const incoming = await waitForCallOccurrences(
    "incoming",
    5,
    "cInsight.showIncomingCalls",
    "Callers did not automatically expand and flatten all five report call sites",
  );
  assert.deepEqual(incoming.map((item) => item.label), [
    "add",
    "add",
    "main",
    "main",
    "main",
  ]);
  assert.deepEqual(incoming.map((item) => item.line), [...addCalls, ...mainCalls]);
  assert.deepEqual(
    incoming.filter((item) => item.canonical).map((item) => [item.label, item.line]),
    [
      ["add", addCalls[0]],
      ["main", mainCalls[0]],
    ],
  );
  assert.ok(incoming.filter((item) => item.canonical).every((item) => item.expandable));
  assert.ok(incoming.every((item) => item.previewMode === "caller"));

  const activated = await vscode.commands.executeCommand<boolean>(
    "cInsight.test.activateCallOccurrence",
    "incoming",
    "main",
    2,
  );
  assert.equal(activated, true);
  const preview = await waitFor(async () => {
    const state = await vscode.commands.executeCommand<{
      uri?: string;
      range?: { start: { line: number } };
    }>("cInsight.test.previewState");
    return state?.uri === uri.toString() &&
      state.range?.start.line === mainCalls[1]
      ? state
      : undefined;
  }, "Selecting a caller occurrence did not preview its exact call site");
  assert.equal(preview.range?.start.line, mainCalls[1]);

  await new Promise((resolve) => setTimeout(resolve, 2_300));
  const previewAfterPendingContext = await vscode.commands.executeCommand<{
    uri?: string;
    range?: { start: { line: number } };
  }>("cInsight.test.previewState");
  assert.equal(previewAfterPendingContext?.uri, uri.toString());
  assert.equal(
    previewAfterPendingContext?.range?.start.line,
    mainCalls[1],
    "A pending context detail or preferred-definition retry replaced the selected call site",
  );

  editor.selection = new vscode.Selection(addDefinition, addDefinition);
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<{
      uri?: string;
      range?: { start: { line: number } };
    }>("cInsight.test.previewState");
    return state?.uri === uri.toString() &&
      state.range?.start.line === addDefinition.line
      ? state
      : undefined;
  }, "Deliberate cursor navigation did not reclaim Code Preview");
  await vscode.commands.executeCommand("cInsight.showOutgoingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    return state.outgoingRoots.includes("add") ? state : undefined;
  }, "Callees did not prepare add as the root");
  const outgoing = await waitForCallOccurrences(
    "outgoing",
    2,
    "cInsight.showOutgoingCalls",
    "Callees did not automatically expand and flatten both calls to report",
  );
  assert.deepEqual(outgoing.map((item) => item.label), ["report", "report"]);
  assert.deepEqual(outgoing.map((item) => item.line), addCalls);
  await verifySeparatedTreeInteraction("cInsight.callees", "add", true);
  assert.deepEqual(outgoing.map((item) => item.canonical), [true, false]);
  assert.ok(outgoing.every((item) => item.previewMode === "callee-call-site"));
  // These probes open the editor and intentionally arm cursor-follow suppression.
  // Keep them after cursor-follow assertions so scripted selections are not mistaken for mouse input.
  const probeEditor = await vscode.window.showTextDocument(document);
  probeEditor.selection = new vscode.Selection(reportDefinition, reportDefinition);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitForCallOccurrences("incoming", 5, "cInsight.showIncomingCalls", "Caller interaction root was not restored");
  await vscode.commands.executeCommand("cInsight.pinCallHierarchy");
  try {
    // The host echoes programmatic selection changes asynchronously. Wait for
    // the editor to confirm the position before simulating a toolbar click.
    const move = async (position: vscode.Position) => {
      let accepted = false;
      const listener = vscode.window.onDidChangeTextEditorSelection(event => {
        if (event.textEditor === probeEditor && event.selections[0].active.isEqual(position)) accepted = true;
      });
      try {
        probeEditor.selection = new vscode.Selection(position, position);
        await waitFor(async () => accepted || undefined, "Editor did not confirm the refresh target");
      } finally { listener.dispose(); }
    };
    const before = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    const other = findPosition(document, "int main", "main");
    await move(other);
    await vscode.commands.executeCommand("cInsight.preview.refresh");
    const previewLine = async () => (await vscode.commands.executeCommand<{
      range: {start: {line: number}};
    }>("cInsight.test.previewState")).range.start.line;
    assert.equal(await previewLine(), other.line);
    await vscode.commands.executeCommand("cInsight.callers.refresh");
    const refreshed = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    assert.deepEqual(refreshed.incomingRoots, ["main"]);
    assert.equal(refreshed.pinned, true);
    assert.deepEqual(refreshed.outgoingRoots, before.outgoingRoots);
    assert.deepEqual(refreshed.outgoingOccurrences, before.outgoingOccurrences);
    assert.ok(!refreshed.incomingLabels.some(label => label.startsWith("Pinned:")));
    await move(new vscode.Position(1, 0));
    await vscode.commands.executeCommand("cInsight.preview.refresh");
    await vscode.commands.executeCommand("cInsight.callers.refresh");
    assert.equal(await previewLine(), other.line);
    assert.deepEqual((await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState")).incomingRoots, ["main"]);
    await move(reportDefinition);
    await vscode.commands.executeCommand("cInsight.callers.refresh");
    const restored = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    assert.deepEqual(restored.incomingRoots, ["report"]);
    assert.equal(restored.incomingOccurrences.length, 5);
    assert.deepEqual(restored.outgoingRoots, before.outgoingRoots);
    await verifySeparatedTreeInteraction("cInsight.callers", "add", false);
  } finally {
    await vscode.commands.executeCommand("cInsight.unpinCallHierarchy");
  }
}

async function verifyMacroCallers(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri ??
    assert.fail("The C++ fixture workspace was not opened");
  const uri = vscode.Uri.joinPath(workspace, "src", "call_sites.c");
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const macroUse = findPosition(
    document,
    "MACRO_TARGET_2(value)",
    "MACRO_TARGET_2",
  );
  const macroDefinition = findPosition(
    document,
    "#define MACRO_TARGET_2",
    "MACRO_TARGET_2",
  );
  editor.selection = new vscode.Selection(macroUse, macroUse);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");

  const macroState = await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    return state.incomingRoots[0] === "MACRO_TARGET_2" &&
      state.incomingOccurrences.length === 1
      ? state
      : undefined;
  }, "Macro Callers did not retain the selected macro identity");
  assert.equal(macroState.incomingRootLocations[0].line, macroDefinition.line);
  assert.deepEqual(macroState.outgoingRoots, ["macro_target"]);
  assert.deepEqual(
    macroState.incomingOccurrences.map((item) => item.label),
    ["macro_user"],
  );
  assert.equal(macroState.incomingOccurrences[0].line, macroUse.line);
  assert.equal(macroState.incomingDeclarations.length, 0);

  const switched = await vscode.commands.executeCommand<boolean>(
    "cInsight.callers.showExpandedTarget",
  );
  assert.equal(switched, true);
  const expandedState = await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const labels = state.incomingOccurrences.map((item) => item.label);
    return state.incomingRoots[0] === "macro_target" &&
      labels.includes("macro_user") &&
      labels.includes("direct_macro_target_user")
      ? state
      : undefined;
  }, "Expanded function Callers did not replace the macro-usage result");
  assert.ok(
    expandedState.incomingOccurrences.length >= 2,
    "Expanded target should include both macro and direct calls",
  );
  assert.deepEqual(expandedState.outgoingRoots, ["macro_target"]);

  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    return state.incomingRoots[0] === "MACRO_TARGET_2" &&
      state.incomingOccurrences.length === 1
      ? state
      : undefined;
  }, "Refreshing Callers did not restore macro-use semantics");

  editor.selection = new vscode.Selection(macroDefinition, macroDefinition);
  await waitForNavigationIdle();
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  const definitionState = await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    return state.incomingRoots[0] === "MACRO_TARGET_2" &&
      state.incomingOccurrences.length === 1 &&
      state.incomingOccurrences[0].line === macroUse.line &&
      state.session?.position.line === macroDefinition.line
      ? state
      : undefined;
  }, "Macro definition Callers did not show the macro's use sites");
  assert.equal(definitionState.incomingRootLocations[0].line, macroDefinition.line);

  const resolvedFromDefinition = await vscode.commands.executeCommand<boolean>(
    "cInsight.callers.showExpandedTarget",
  );
  assert.equal(resolvedFromDefinition, true);
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const labels = state.incomingOccurrences.map((item) => item.label);
    return state.incomingRoots[0] === "macro_target" &&
      labels.includes("macro_user") &&
      labels.includes("direct_macro_target_user")
      ? state
      : undefined;
  }, "Macro definition did not lazily resolve the expanded function Callers");
}

async function verifyNonCallableMacroCallers(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders![0].uri;
  const uri = vscode.Uri.joinPath(workspace, "src", "call_sites.c");
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const aliasLine = findPosition(document, "#define MACRO_TARGET_2", "MACRO_TARGET_2").line;
  const replacement = new vscode.Position(aliasLine,
    document.lineAt(aliasLine).text.lastIndexOf("MACRO_TARGET") + 1);
  editor.selection = new vscode.Selection(replacement, replacement);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    return state.incomingRoots[0] === "MACRO_TARGET" &&
      state.incomingNavigationLabels.filter((name) => name === "MACRO_TARGET").length > 0
      ? state : undefined;
  }, "A macro used on the right of another definition did not retain direct-use semantics");
  const aliasRows = await resultRows();
  assert.ok(aliasRows.some((row) => row.parent && row.uri === uri.toString() && row.line === aliasLine));
  assert.ok(!aliasRows.some((row) => row.label === "macro_user" || row.label === "direct_macro_target_user"));

  const aliasesUri = vscode.Uri.joinPath(workspace, "include", "macro_aliases.h");
  assert.ok(!vscode.workspace.textDocuments.some((item) => item.uri.toString() === aliasesUri.toString()));
  const number = findPosition(document, "return MACRO_VALUE(MACRO_NUMBER)", "MACRO_NUMBER");
  editor.selection = new vscode.Selection(number, number);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    return state.incomingRoots[0] === "MACRO_NUMBER" &&
      state.incomingOccurrences.some((item) => item.label === "numeric_macro_user")
      ? state : undefined;
  }, "Numeric macro uses did not produce a References-based root");
  const numericRows = await resultRows();
  const providerReferences = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider", uri, number,
  );
  // clangd versions/index states differ in whether references from included
  // headers are reported before that header has ever been opened. Assert
  // preservation for every one actually supplied, not invented references.
  for (const reference of providerReferences.filter((item) => item.uri.toString() === aliasesUri.toString())) {
    assert.ok(numericRows.some((row) => row.parent && row.uri === aliasesUri.toString() &&
      row.line === reference.range.start.line),
    `The unopened header reference was lost: ${JSON.stringify(numericRows)}`);
  }
  assert.ok(!vscode.workspace.textDocuments.some((item) => item.uri.toString() === aliasesUri.toString()),
    "Macro caller labels must not implicitly open every referenced source file");
  const numericState = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
  assert.deepEqual(numericState.outgoingRoots, []);

  const expression = findPosition(document, "return MACRO_VALUE(MACRO_NUMBER)", "MACRO_VALUE");
  editor.selection = new vscode.Selection(expression, expression);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    return state.incomingRoots[0] === "MACRO_VALUE" && state.incomingOccurrences.length === 1
      ? state : undefined;
  }, "Expression macro uses did not produce their own caller occurrence");

  const headerUri = vscode.Uri.joinPath(workspace, "include", "macro_values.h");
  const header = await vscode.workspace.openTextDocument(headerUri);
  const headerEditor = await vscode.window.showTextDocument(header);
  const definition = findPosition(header, "#define MACRO_NUMBER ", "MACRO_NUMBER");
  headerEditor.selection = new vscode.Selection(definition, definition);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    return state.incomingRoots[0] === "MACRO_NUMBER" &&
      state.incomingOccurrences.some((item) => item.label === "numeric_macro_user")
      ? state : undefined;
  }, "A header macro definition lost its cross-file uses");
  const unused = findPosition(header, "#define MACRO_UNUSED", "MACRO_UNUSED");
  headerEditor.selection = new vscode.Selection(unused, unused);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>("cInsight.test.callHierarchyState");
    return state.incomingRoots[0] === "MACRO_UNUSED" && state.incomingOccurrences.length === 0
      ? state : undefined;
  }, "An unused macro definition should remain a valid empty macro root");
  console.log("Real clangd macro regressions passed: replacement tokens, numeric/expression macros, unopened reference headers, and header definitions.");
}

async function resultRows(): Promise<Array<{
  label: string; parent?: string; uri?: string; line?: number;
}>> {
  return vscode.commands.executeCommand("cInsight.test.resultTreeInteraction", "cInsight.callers");
}

async function verifyMemberCallerScope(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri ??
    assert.fail("The C++ fixture workspace was not opened");
  const uri = vscode.Uri.joinPath(workspace, "src", "call_sites.c");
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  const selectedAccesses = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).filter(({ text }) => text.includes("selected->value"));
  const otherAccess = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).find(({ text }) => text.includes("other->value"));
  const unresolvedAccess = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).find(({ text }) => text.includes("member_factory()->value"));
  assert.equal(selectedAccesses.length, 2);
  assert.ok(otherAccess);
  assert.ok(unresolvedAccess);
  const character = selectedAccesses[0].text.indexOf("value") + 1;
  const position = new vscode.Position(selectedAccesses[0].line, character);
  editor.selection = new vscode.Selection(position, position);
  const memberConfiguration = vscode.workspace.getConfiguration(
    "cInsight.callHierarchy",
    uri,
  );
  assert.equal(
    memberConfiguration.get("classifyMemberCallers", false),
    false,
  );
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  const unclassified = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const direct = value.incomingOccurrences.filter((item) => item.depth === 1);
    return value.incomingRoots.includes("value") &&
      direct.length === 4 &&
      direct.every((item) => item.memberScope === undefined) &&
      value.incomingScopeHeadings.length === 0
      ? value
      : undefined;
  }, "Default member callers did not preserve the raw Provider result");
  assert.equal(unclassified.incomingScopeHeadings.length, 0);

  await memberConfiguration.update(
    "classifyMemberCallers",
    true,
    vscode.ConfigurationTarget.Global,
  );
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");

  const state = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const direct = value.incomingOccurrences.filter((item) => item.depth === 1);
    const same = direct.filter((item) => item.memberScope === "same-variable");
    const other = direct.filter((item) => item.memberScope === "other-variable");
    const unresolved = direct.filter(
      (item) => item.memberScope === "unresolved-variable",
    );
    return value.incomingRoots.includes("value") &&
      same.length === 2 &&
      other.length === 1 &&
      unresolved.length === 1
      ? value
      : undefined;
  }, "Member callers did not prioritize the selected variable");
  const direct = state.incomingOccurrences.filter((item) => item.depth === 1);
  assert.deepEqual(
    direct
      .filter((item) => item.memberScope === "same-variable")
      .map((item) => item.line),
    selectedAccesses.map((item) => item.line),
  );
  assert.deepEqual(
    direct
      .filter((item) => item.memberScope === "unresolved-variable")
      .map((item) => item.line),
    [unresolvedAccess.line],
  );
  assert.deepEqual(
    direct
      .filter((item) => item.memberScope === "other-variable")
      .map((item) => item.line),
    [otherAccess.line],
  );
  assert.equal(state.incomingScopeHeadings.length, 3);
  assert.match(state.incomingScopeHeadings[0], /Selected variable/);
  assert.match(state.incomingScopeHeadings[1], /Other variables/);
  assert.match(state.incomingScopeHeadings[2], /could not be determined/);
  assert.equal(state.session?.uri, uri.toString());
  assert.equal(state.session?.position.line, selectedAccesses[0].line);

  const selectedNested = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).filter(({ text }) => text.includes("selected->leaf->rate"));
  const otherNested = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).find(({ text }) => text.includes("other->leaf->rate"));
  const unresolvedNested = Array.from(
    { length: document.lineCount },
    (_, line) => ({ line, text: document.lineAt(line).text }),
  ).find(({ text }) => text.includes("member_factory()->leaf->rate"));
  assert.equal(selectedNested.length, 2);
  assert.ok(otherNested);
  assert.ok(unresolvedNested);
  const nestedPosition = new vscode.Position(
    selectedNested[0].line,
    selectedNested[0].text.indexOf("rate") + 1,
  );
  editor.selection = new vscode.Selection(nestedPosition, nestedPosition);
  await vscode.commands.executeCommand("cInsight.showIncomingCalls");
  const nestedState = await waitFor(async () => {
    const value = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const direct = value.incomingOccurrences.filter((item) => item.depth === 1);
    return value.incomingRoots.includes("rate") &&
      direct.filter((item) => item.memberScope === "same-variable").length === 2 &&
      direct.filter((item) => item.memberScope === "other-variable").length === 1 &&
      direct.filter((item) => item.memberScope === "unresolved-variable").length === 1
      ? value
      : undefined;
  }, "Nested member callers did not preserve the complete access chain");
  const nestedDirect = nestedState.incomingOccurrences.filter(
    (item) => item.depth === 1,
  );
  assert.deepEqual(
    nestedDirect
      .filter((item) => item.memberScope === "same-variable")
      .map((item) => item.line),
    selectedNested.map((item) => item.line),
  );
  assert.ok(nestedDirect.some(
    (item) =>
      item.line === otherNested.line && item.memberScope === "other-variable",
  ));
  assert.ok(nestedDirect.some(
    (item) =>
      item.line === unresolvedNested.line &&
      item.memberScope === "unresolved-variable",
  ));
  await memberConfiguration.update(
    "classifyMemberCallers",
    false,
    vscode.ConfigurationTarget.Global,
  );
}

async function waitForCallOccurrences(
  direction: "incoming" | "outgoing",
  expected: number,
  refreshCommand: "cInsight.showIncomingCalls" | "cInsight.showOutgoingCalls",
  message: string,
  timeoutMs = 60_000,
): Promise<CallOccurrenceProbe[]> {
  const deadline = Date.now() + timeoutMs;
  let nextRefreshAt = 0;
  let bestObserved: CallOccurrenceProbe[] = [];
  while (Date.now() < deadline) {
    const state = await vscode.commands.executeCommand<CallHierarchyProbe>(
      "cInsight.test.callHierarchyState",
    );
    const occurrences = direction === "incoming"
      ? state.incomingOccurrences
      : state.outgoingOccurrences;
    const direct = occurrences.filter((item) => item.depth === 1);
    if (direct.length === expected) {
      return direct;
    }
    if (direct.length > bestObserved.length) {
      bestObserved = direct;
    }
    if (Date.now() >= nextRefreshAt) {
      await vscode.commands.executeCommand(refreshCommand);
      nextRefreshAt = Date.now() + 2_000;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `${message}; observed at most ${bestObserved.length}/${expected}: ${bestObserved
      .map((item) => `${item.label}@${item.line + 1}`)
      .join(", ")}`,
  );
}

function findPosition(
  document: vscode.TextDocument,
  lineFragment: string,
  symbol: string,
): vscode.Position {
  for (let line = 0; line < document.lineCount; line += 1) {
    const text = document.lineAt(line).text;
    if (!text.includes(lineFragment)) {
      continue;
    }
    const character = text.indexOf(symbol);
    assert.ok(character >= 0, `Could not find ${symbol} in ${lineFragment}`);
    return new vscode.Position(line, character + 1);
  }
  return assert.fail(`Could not find line containing ${lineFragment}`);
}

function counter(
  snapshot: { counters: Record<string, number> },
  name: string,
): number {
  return snapshot.counters[name] ?? 0;
}

async function waitForNavigationIdle(): Promise<void> {
  let idleSince: number | undefined;
  await waitFor(async () => {
    const state = await vscode.commands.executeCommand<{
      scheduler: { active: number; queued: number };
    }>("cInsight.test.navigationState");
    if (state.scheduler.active !== 0 || state.scheduler.queued !== 0) {
      idleSince = undefined;
      return undefined;
    }
    idleSince ??= Date.now();
    return Date.now() - idleSince >= 2_500 ? state : undefined;
  }, "Navigation requests did not become idle");
}

async function waitFor<T>(
  query: () => Promise<T | undefined>,
  message: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await query();
      if (value !== undefined) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    lastError === undefined ? message : `${message}: ${String(lastError)}`,
  );
}
