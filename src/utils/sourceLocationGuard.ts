import { createHash } from "node:crypto";
import * as vscode from "vscode";
import { sourceProof } from "../builtin/sourceProvenance";
import { INDEX_ENCODINGS } from "../builtin/model";

/** Older hosts ignore the options argument. Never change an existing editor's buffer. */
export function openSourceDocument(uri: vscode.Uri, range?: object): Thenable<vscode.TextDocument> {
  const proof = range && sourceProof(range);
  const encoding = proof?.encoding;
  if (!encoding || proof.uri !== uri.toString() || !INDEX_ENCODINGS.some(name => name === encoding)) {
    return vscode.workspace.openTextDocument(uri);
  }
  const existing = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === proof.uri);
  if (existing) return Promise.resolve(existing);
  return vscode.workspace.openTextDocument(uri, { encoding: encoding === "big5" ? "cp950" : encoding });
}

const hashes = new WeakMap<vscode.TextDocument, { version: number; hash: string }>();
const notified = new WeakMap<vscode.TextDocument, string>();
export class SourceEncodingMismatch extends Error {}
/** Called for the one selected document, never for every returned reference. */
export function assertSourceLocation(document: vscode.TextDocument, range: vscode.Range): void {
  const proof = sourceProof(range);
  if (!proof) return;
  let actual = hashes.get(document);
  if (!actual || actual.version !== document.version) {
    actual = { version: document.version, hash: createHash("sha256").update(document.getText()).digest("hex") };
    hashes.set(document, actual);
  }
  if (proof.uri === document.uri.toString() && actual.hash === proof.hash) return;
  const expected = proof.encoding === "big5" ? "cp950" : proof.encoding;
  if (!document.isDirty && expected && (document.encoding ? document.encoding !== expected : expected !== "utf8")) {
    const message = vscode.l10n.t("The editor text differs from the index. Reopen the file with encoding {encoding}, then refresh the result.", { encoding: expected.toUpperCase() });
    const key = document.version + ":" + expected;
    if (notified.get(document) !== key) {
      notified.set(document, key);
      void vscode.window.showWarningMessage(vscode.workspace.asRelativePath(document.uri) + ": " + message);
    }
    throw new SourceEncodingMismatch(message);
  }
  throw new Error(vscode.l10n.t("This source file has changed. Refresh the result before navigating to it."));
}
