import { createHash } from "node:crypto";
import * as vscode from "vscode";
import { sourceProof } from "../builtin/sourceProvenance";
import { INDEX_ENCODINGS } from "../builtin/model";
import { logger } from "../diagnostics/logger";

// 1.99 exposes TextDocument.encoding but rejects openTextDocument's encoding
// option as a proposed API. Its presence is not a capability check.
export function supportsDocumentEncoding(version: string): boolean {
  const [major, minor] = version.split(".").map(Number);
  return major > 1 || (major === 1 && minor >= 100);
}

/** Reuse loaded documents without re-decoding or overwriting editor buffers. */
export async function openSourceDocument(uri: vscode.Uri, range?: object): Promise<vscode.TextDocument> {
  const proof = range && sourceProof(range);
  let encoding: string | undefined;
  if (proof?.encoding && proof.uri === uri.toString() && INDEX_ENCODINGS.some(name => name === proof.encoding)) {
    const existing = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === proof.uri);
    if (existing) return existing;
    if (supportsDocumentEncoding(vscode.version)) {
      encoding = proof.encoding === "big5" ? "cp950" : proof.encoding;
    } else {
      logger.debug("Navigation", () => `openTextDocument vscode=${vscode.version} encoding=editor indexEncoding=${proof.encoding} target=${logger.file(uri.fsPath)}`);
    }
  }
  try {
    return await (encoding
      ? vscode.workspace.openTextDocument(uri, { encoding })
      : vscode.workspace.openTextDocument(uri));
  } catch (error) {
    logger.error("Navigation", () => `openTextDocument failed vscode=${vscode.version} encoding=${encoding ?? "editor"} target=${logger.file(uri.fsPath)}`, error);
    throw error;
  }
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
      logger.warn("Navigation", () => `Source encoding mismatch target=${logger.file(document.uri.fsPath)} expected=${expected} actual=${document.encoding ?? "unknown"}`);
      void vscode.window.showWarningMessage(vscode.workspace.asRelativePath(document.uri) + ": " + message);
    }
    throw new SourceEncodingMismatch(message);
  }
  logger.warn("Navigation", () => `Source no longer matches index target=${logger.file(document.uri.fsPath)}:${range.start.line + 1}`);
  throw new Error(vscode.l10n.t("This source file has changed. Refresh the result before navigating to it."));
}
