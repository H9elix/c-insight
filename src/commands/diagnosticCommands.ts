import { setAnalysisPath } from "./analysisPaths";
import * as vscode from "vscode";
import { ClangdManager } from "../clangd/clangdManager";
import { ProjectDiagnostics } from "../diagnostics/projectDiagnostics";
import { COMMANDS, INTERNAL_COMMANDS } from "../ids";
import { RegisterCommand } from "./commandRegistrar";
import type { AnalysisEngine } from "../analysis/analysisEngine";

export function registerDiagnosticCommands(
  register: RegisterCommand,
  manager: ClangdManager,
  diagnostics: ProjectDiagnostics,
  focusStatus: (target?: string) => Thenable<unknown> = () => vscode.commands.executeCommand(INTERNAL_COMMANDS.STATUS_FOCUS),
  engine: AnalysisEngine = "clangd",
): void {
  register(COMMANDS.DIAGNOSTICS_REFRESH, () => {
    if (engine !== "builtin") diagnostics.invalidateCompilationDatabase();
    return diagnostics.refresh();
  });
  register(COMMANDS.OPEN_PROJECT_DIAGNOSTICS, async target => {
    if (engine === "builtin" && typeof target === "string" && target.startsWith("builtin-skips")) {
      await diagnostics.refresh();
      return focusStatus(target);
    }
    return focusStatus();
  });
  if (engine === "builtin") register(INTERNAL_COMMANDS.BUILTIN_FILE_ACTION, arg => diagnostics.builtinFileAction(arg));
  register(COMMANDS.DIAGNOSTICS_SHOW_CLANGD_LOG, () => manager.showLog());
  register(COMMANDS.DIAGNOSTICS_COPY_REPORT, () => diagnostics.copyReport("text"));
  register(COMMANDS.DIAGNOSTICS_EXPORT_TEXT, () => diagnostics.exportReport("text"));
  register(COMMANDS.DIAGNOSTICS_EXPORT_JSON, () => diagnostics.exportReport("json"));
  register(COMMANDS.INDEX_REFRESH, () => vscode.commands.executeCommand(engine === "builtin" ? COMMANDS.BUILTIN_UPDATE_INDEX : COMMANDS.RESTART_CLANGD));
  register(COMMANDS.DIAGNOSTICS_SELECT_COMPILATION_DATABASE, () => setAnalysisPath("compileCommandsDir"));
  register(COMMANDS.DIAGNOSTICS_CLEAR_COMPILATION_DATABASE, () => setAnalysisPath("compileCommandsDir", true));
}
