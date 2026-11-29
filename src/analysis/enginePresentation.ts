export type PresentedAnalysisEngine = "clangd" | "microsoft" | "tree-sitter";

export function analysisEngineDisplayName(
  engine: PresentedAnalysisEngine,
): string {
  if (engine === "tree-sitter") return "Tree-sitter source index";
  return engine === "microsoft"
    ? "Microsoft C/C++ language service (cpptools)"
    : "clangd";
}

export interface CompilationDatabaseChangePresentation {
  message: string;
  primaryAction: "Restart clangd" | "Reload Window";
}

export function compilationDatabaseChangePresentation(
  engine: PresentedAnalysisEngine,
  change: "created" | "changed" | "deleted",
): CompilationDatabaseChangePresentation {
  if (engine === "tree-sitter") return {
    message: "C Insight: The Tree-sitter source index does not use the compilation database.",
    primaryAction: "Reload Window",
  };
  if (engine === "microsoft") {
    return {
      message:
        `C Insight: The active compilation database was ${change}. ` +
        "Microsoft C/C++ manages its own configuration reload; reload the window if results remain stale.",
      primaryAction: "Reload Window",
    };
  }
  return {
    message:
      `C Insight: The active compilation database was ${change}. ` +
      "Restart clangd to reload all compile commands?",
    primaryAction: "Restart clangd",
  };
}
