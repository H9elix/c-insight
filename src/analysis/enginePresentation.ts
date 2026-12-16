import type { l10n } from "vscode";

type Messages = Pick<typeof l10n, "t">;

export type PresentedAnalysisEngine = "clangd" | "microsoft" | "builtin";

export function analysisEngineDisplayName(
  engine: PresentedAnalysisEngine,
): string {
  if (engine === "builtin") return "Built-in Index";
  return engine === "microsoft"
    ? "Microsoft C/C++ language service (cpptools)"
    : "clangd";
}

export interface CompilationDatabaseChangePresentation {
  message: string;
  primaryAction: { title: string; action: "restart" | "reload" };
  later: { title: string; action: "later" };
}

export function compilationDatabaseChangePresentation(
  l10n: Messages,
  engine: PresentedAnalysisEngine,
  change: "created" | "changed" | "deleted",
): CompilationDatabaseChangePresentation {
  const summary = change === "created" ? l10n.t("The active compilation database was created.")
    : change === "deleted" ? l10n.t("The active compilation database was deleted.")
    : l10n.t("The active compilation database was changed.");
  const instructions = engine === "clangd"
    ? l10n.t("Restart clangd to reload all compile commands?")
    : l10n.t("Microsoft C/C++ manages its own configuration reload; reload the window if results remain stale.");
  return {
    message: engine === "builtin" ? l10n.t("C Insight: The Built-in Index does not use the compilation database.")
      : `C Insight: ${summary} ${instructions}`,
    primaryAction: engine === "clangd" ? { title: l10n.t("Restart clangd"), action: "restart" }
      : { title: l10n.t("Reload Window"), action: "reload" },
    later: { title: l10n.t("Later"), action: "later" },
  };
}
