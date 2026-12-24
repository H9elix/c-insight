import type { InsightLogger } from "../diagnostics/logger";
import * as vscode from "vscode";
import type { AnalysisService } from "../analysis/analysisService";
import type { DocumentSymbol } from "vscode-languageclient/node";
import type { SourceRange } from "./model";
import type { CallNode, LocationResult } from "../models/types";
import { BUILTIN_EXTENSIONS } from "./model";
import { isBuiltinCachePath } from "./cachePolicy";
import { builtinLegend } from "./semanticTokens";

const selector: vscode.DocumentSelector = ["c", "cpp"].map(language => ({ scheme: "file", language }));
const completionKind: Record<number, vscode.CompletionItemKind> = {
  0: vscode.CompletionItemKind.Keyword, 3: vscode.CompletionItemKind.Module, 5: vscode.CompletionItemKind.Class,
  6: vscode.CompletionItemKind.Method, 8: vscode.CompletionItemKind.Field, 10: vscode.CompletionItemKind.Enum,
  12: vscode.CompletionItemKind.Function, 13: vscode.CompletionItemKind.Variable, 14: vscode.CompletionItemKind.Constant,
  22: vscode.CompletionItemKind.EnumMember, 23: vscode.CompletionItemKind.Struct, 26: vscode.CompletionItemKind.TypeParameter,
};

function nativeRange({ start, end }: SourceRange): vscode.Range {
  return new vscode.Range(start.line, start.character, end.line, end.character);
}

// LSP SymbolKind is one-based. VS Code's public enum is zero-based.
function outline(symbol: DocumentSymbol): vscode.DocumentSymbol {
  const result = new vscode.DocumentSymbol(symbol.name, symbol.detail ?? "", symbol.kind - 1,
    nativeRange(symbol.range), nativeRange(symbol.selectionRange));
  result.children = symbol.children?.map(outline) ?? [];
  return result;
}

function locations(values: LocationResult[]): vscode.Location[] {
  const unique = new Map<string, vscode.Location>();
  for (const { uri, range } of values) {
    const { line, character } = range.start;
    unique.set(`${uri}:${line}:${character}`, new vscode.Location(uri, range));
  }
  return [...unique.values()];
}

/** Adapt our own analysis service directly. Executing public commands here would recurse. */
export function registerEditorProviders(analysis: AnalysisService, active: () => boolean, log: InsightLogger): vscode.Disposable[] {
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
      if (current() && !(error instanceof vscode.CancellationError)) log.error("Index", "Editor query failed", error);
    }
    return undefined;
  }

  // VS Code keeps the provider's original items for expansion. Retain the worker
  // ID and source proof, never rebind a stale item from just a name and position.
  const callNodes = new WeakMap<vscode.CallHierarchyItem, CallNode>();
  const callItem = (node: CallNode) => {
    const { kind, name, detail, uri, range, selectionRange } = node.raw;
    const item = new vscode.CallHierarchyItem(kind - 1, name, detail ?? "", vscode.Uri.parse(uri),
      nativeRange(range), nativeRange(selectionRange));
    callNodes.set(item, node);
    return item;
  };
  const pending = new WeakMap<vscode.TextDocument, symbol>();
  const legend = new vscode.SemanticTokensLegend(builtinLegend.tokenTypes, builtinLegend.tokenModifiers);
  const colors = (doc: vscode.TextDocument, token: vscode.CancellationToken, range?: vscode.Range) =>
    run(doc, token, async () => {
      const data = await analysis.builtinColors?.tokens(doc, range, token);
      return data && new vscode.SemanticTokens(data);
    });
  return [
    vscode.languages.registerDocumentSemanticTokensProvider(selector, {
      onDidChangeSemanticTokens: analysis.builtinColors?.onDidChange,
      provideDocumentSemanticTokens: colors,
    }, legend),
    vscode.languages.registerDocumentRangeSemanticTokensProvider(selector, {
      provideDocumentRangeSemanticTokens: (doc, range, token) => colors(doc, token, range),
    }, legend),
    vscode.languages.registerCompletionItemProvider(selector, {
      provideCompletionItems: (doc, pos, token, context) => run(doc, token, async () => {
        const trigger = context.triggerCharacter;
        if (trigger === ">" || trigger === ":") {
          const pair = doc.lineAt(pos.line).text.slice(pos.character - 2, pos.character);
          if (pair !== "->" && pair !== "::") return;
        }
        const request = Symbol();
        const version = doc.version;
        pending.set(doc, request);
        const current = () => pending.get(doc) === request && !doc.isClosed && doc.version === version && !token.isCancellationRequested && active();
        // Automatic word suggestions and Ctrl+Space both arrive as Invoke.
        await new Promise(resolve => setTimeout(resolve, 25));
        if (!current()) return;
        const result = await analysis.builtinCompletions(doc.uri, doc.offsetAt(pos), token);
        if (!result || !current()) return;
        const range = doc.getWordRangeAtPosition(pos, /[A-Za-z_]\w*/) ?? new vscode.Range(pos, pos);
        return new vscode.CompletionList(result.items.map((symbol, index) => {
          const item = new vscode.CompletionItem(symbol.name, completionKind[symbol.kind]);
          item.sortText = index.toString().padStart(3, "0");
          item.range = range;
          item.insertText = symbol.name;
          item.detail = symbol.uri ? symbol.signature + " · " + vscode.workspace.asRelativePath(vscode.Uri.parse(symbol.uri)) : symbol.signature;
          return item;
        }), result.incomplete);
      }),
    }, ".", ">", ":"),
    vscode.languages.registerCallHierarchyProvider(selector, {
      prepareCallHierarchy: (doc, pos, token) => run(doc, token, async () =>
        (await analysis.prepareCallHierarchy(doc.uri, pos, token)).map(callItem)),
      provideCallHierarchyIncomingCalls: (item, token) => run(undefined, token, async () => {
        const node = callNodes.get(item);
        if (!node) return [];
        return (await analysis.incomingCalls(node, token)).map(edge =>
          new vscode.CallHierarchyIncomingCall(callItem(analysis.callNode(edge.from)), edge.fromRanges.map(nativeRange)));
      }),
      provideCallHierarchyOutgoingCalls: (item, token) => run(undefined, token, async () => {
        const node = callNodes.get(item);
        if (!node) return [];
        return (await analysis.outgoingCalls(node, token)).map(edge =>
          new vscode.CallHierarchyOutgoingCall(callItem(analysis.callNode(edge.to)), edge.fromRanges.map(nativeRange)));
      }),
    }),
    vscode.languages.registerDocumentSymbolProvider(selector, {
      provideDocumentSymbols: (doc, token) => run(doc, token, async () => {
        const nodes = await analysis.documentSymbols(doc.uri);
        return nodes.filter((item): item is DocumentSymbol => "selectionRange" in item).map(outline);
      }, true),
    }),
    vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols: (query, token) => run(undefined, token, async () =>
        (await analysis.workspaceSymbols(query.trim(), token, 1000)).map(item =>
          new vscode.SymbolInformation(item.name, item.kind - 1, item.containerName ?? "",
            new vscode.Location(vscode.Uri.parse(item.location.uri), nativeRange(item.location.range))))),
    }),
    vscode.languages.registerDocumentHighlightProvider(selector, {
      provideDocumentHighlights: (doc, pos, token) => run(doc, token, async () => {
        if (!doc.getWordRangeAtPosition(pos)) return;
        const results = await analysis.documentHighlights(doc.uri, pos, token);
        return results.map(({ range }) => new vscode.DocumentHighlight(nativeRange(range), vscode.DocumentHighlightKind.Text));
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
