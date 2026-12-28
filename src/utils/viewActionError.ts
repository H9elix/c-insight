import * as vscode from "vscode";
import { logger } from "../diagnostics/logger";
import { SourceEncodingMismatch } from "./sourceLocationGuard";

/** Handle rejected Webview actions at the UI boundary. Commands still reject for their callers. */
export function reportViewActionError(view: string, error: unknown, message?: string): void {
  // The location guard already logged and explained how to reopen this document.
  if (error instanceof SourceEncodingMismatch || error instanceof vscode.CancellationError) return;
  logger.error("Navigation", `${view} action failed`, error);
  void vscode.window.showErrorMessage(message ?? `C Insight: ${String(error)}`);
}
