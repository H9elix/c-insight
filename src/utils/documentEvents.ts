import type { TextDocument } from "vscode";

// Output channels are text documents too. Test the URI, not the language:
// channels can set a language and ordinary project files can contain logs.
export function isOutputDocument(document: TextDocument): boolean {
  return document.uri.scheme === "output";
}
