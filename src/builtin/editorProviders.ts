import * as vscode from "vscode";
import type { AnalysisService } from "../analysis/analysisService";
import type { LocationResult } from "../models/types";
import { BUILTIN_EXTENSIONS } from "./model";
import { isBuiltinCachePath } from "./cachePolicy";

const selector: vscode.DocumentSelector = ["c", "cpp"].map(language => ({ scheme: "file", language }));

function locations(values: LocationResult[]): vscode.Location[] {
  const unique = new Map<string, vscode.Location>();
  for (const { uri, range } of values) {
    const { line, character } = range.start;
    unique.set(`${uri}:${line}:${character}`, new vscode.Location(uri, range));
  }
  return [...unique.values()];
}

/** Adapt our own analysis service directly. Executing public commands here would recurse. */
export function registerEditorProviders(analysis: AnalysisService, active: () => boolean, log: vscode.OutputChannel): vscode.Disposable[] {
  async function run<T>(doc: vscode.TextDocument | undefined, token: vscode.CancellationToken,
    work: () => Promise<T>, outline = false): Promise<T | undefined> {
    if (doc && (!BUILTIN_EXTENSIONS.test(doc.uri.fsPath) || isBuiltinCachePath(doc.uri.path))) return;
    const version = doc?.version;
    const current = () => !token.isCancellationRequested && !doc?.isClosed && doc?.version === version && active();
    if (!current() || analysis.awaitingEngine) return;
    try {
      if (!outline && analysis.needsSetup) {
        await analysis.checkExistingIndex();
        if (analysis.needsSetup || !current()) return;
      }
      const answer = await work();
      if (current()) return answer;
    } catch (error) {
      if (current() && !(error instanceof vscode.CancellationError)) log.appendLine("Built-in editor query: " + String(error));
    }
    return undefined;
  }

  return [
    vscode.languages.registerDocumentHighlightProvider(selector, {
      provideDocumentHighlights: (doc, pos, token) => run(doc, token, async () => {
        if (!doc.getWordRangeAtPosition(pos)) return;
        const results = await analysis.documentHighlights(doc.uri, pos, token);
        return results.map(({ range: { start, end } }) => new vscode.DocumentHighlight(
          new vscode.Range(start.line, start.character, end.line, end.character), vscode.DocumentHighlightKind.Text));
      }),
    }),
    vscode.languages.registerDefinitionProvider(selector, {
      provideDefinition: (doc, pos, token) => run(doc, token, async () => locations(await analysis.definition(doc.uri, pos, token))),
    }),
    vscode.languages.registerDeclarationProvider(selector, {
      provideDeclaration: (doc, pos, token) => run(doc, token, async () => locations(await analysis.declaration(doc.uri, pos, token))),
    }),
    vscode.languages.registerReferenceProvider(selector, {
      provideReferences: (doc, pos, context, token) => run(doc, token, async () =>
        locations(await analysis.references(doc.uri, pos, context.includeDeclaration, token))),
    }),
    vscode.languages.registerHoverProvider(selector, {
      provideHover: (doc, pos, token) => run(doc, token, async () => {
        const range = doc.getWordRangeAtPosition(pos);
        if (!range) return;
        const signature = await analysis.hover(doc.uri, pos, token);
        if (!signature) return;
        const code = signature.replace(/^`{3}cpp\n/, "").replace(/\n`{3}$/, "");
        return new vscode.Hover(new vscode.MarkdownString().appendCodeblock(code, doc.languageId), range);
      }),
    }),
  ];
}
