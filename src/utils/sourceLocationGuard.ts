import { createHash } from "node:crypto";
import * as vscode from "vscode";
import { sourceProof } from "../builtin/sourceProvenance";

const hashes = new WeakMap<vscode.TextDocument, { version: number; hash: string }>();
/** Called for the one selected document, never for every returned reference. */
export function assertSourceLocation(document: vscode.TextDocument, range: vscode.Range): void {
  const proof = sourceProof(range);
  if (!proof) return;
  let actual = hashes.get(document);
  if (!actual || actual.version !== document.version) {
    actual = { version: document.version, hash: createHash("sha256").update(document.getText()).digest("hex") };
    hashes.set(document, actual);
  }
  if (proof.uri !== document.uri.toString() || actual.hash !== proof.hash) throw new Error(vscode.l10n.t("This source file has changed. Refresh the result before navigating to it."));
}
