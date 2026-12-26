import { includeSearchPaths, shellSplit } from "../includeHierarchy/includeModel";
import type { BuiltinIndexStats } from "../builtin/model";
import { analysisEngineDisplayName } from "../analysis/enginePresentation";

export interface CompilationDatabaseEntry {
  directory: string;
  file: string;
  command?: string;
  arguments?: string[];
}

export interface CompileCommandSummary {
  compiler?: string;
  language?: string;
  standard?: string;
  includePaths: string[];
  systemIncludePaths: string[];
  quoteIncludePaths: string[];
  defines: string[];
  forcedIncludes: string[];
  responseFiles: string[];
}

export interface ProjectDiagnosticsReport {
  schemaVersion: 1;
  generatedAt: string;
  workspaceTrusted: boolean;
  analysisEngine?: "clangd" | "microsoft" | "builtin";
  sourceIndex?: BuiltinIndexStats;
  microsoftProvider?: {
    state: string;
    extensionInstalled: boolean;
    extensionActive: boolean;
    extensionVersion?: string;
    intelliSenseEngine: string;
    conflicts: string[];
    detail: string;
  };
  microsoftCallers?: {
    mode: string;
    queriedNodes: number;
    references: number;
    mappedReferences: number;
    unmappedReferences: number;
    callerFunctions: number;
  };
  microsoftCallees?: {
    queriedNodes: number;
    successful: number;
    failed: number;
    cancelled: number;
    empty: number;
    callees: number;
    averageDurationMs: number;
    maximumDurationMs: number;
  };
  extension?: {
    name: string;
    version: string;
    developer: string;
    license: string;
    vscodeVersion: string;
    nodeVersion: string;
    platform: string;
    architecture: string;
    remoteName?: string;
    extensionMode: string;
  };
  clangd: {
    state: string;
    executable: string;
    version?: string;
    indexStatus: string;
    indexProgress?: string;
  };
  compilationDatabase: {
    path?: string;
    source?: string;
    entries?: number;
    error?: string;
  };
  currentFile?: {
    path: string;
    kind: "source" | "header";
    commandSource: "direct" | "inferred-candidate" | "fallback";
    workingDirectory?: string;
    compileCommand?: string;
    command?: CompileCommandSummary;
    inferredFrom?: string;
    fallbackFlags?: string[];
  };
  diagnostics: DiagnosticCounts & {
    currentFileMessages: Array<{
      line: number;
      severity: string;
      message: string;
    }>;
  };
  runtime?: {
    scheduler: {
      submitted: number;
      coalesced: number;
      started: number;
      completed: number;
      failed: number;
      cancelledBeforeStart: number;
      active: number;
      queued: number;
      peakActive: number;
    };
    requests: {
      measured: number;
      averageDurationMs: number;
      maximumDurationMs: number;
      slow: number;
      lastSlowMethod?: string;
      lastSlowDurationMs?: number;
      failed: number;
      cancelled: number;
      providerActivationDurationMs: number;
      last?: {
        method: string;
        engine: "clangd" | "microsoft" | "builtin";
        outcome: "completed" | "failed" | "cancelled";
        durationMs: number;
        providerActivationDurationMs?: number;
        completedAt: string;
      };
      byMethod: Record<string, {
        measured: number;
        completed: number;
        failed: number;
        cancelled: number;
        averageDurationMs: number;
        maximumDurationMs: number;
      }>;
    };
    counters: Record<string, number>;
    gauges: Record<string, number>;
    limits: Record<string, number>;
  };
}

export type DiagnosticsReportRedaction =
  | "none"
  | "paths"
  | "paths-and-defines";

export interface DiagnosticCounts {
  errors: number;
  warnings: number;
  information: number;
  hints: number;
  missingIncludes: number;
}

export function compilationCommand(
  entry: CompilationDatabaseEntry,
): string | undefined {
  return entry.command ?? entry.arguments?.join(" ");
}

export function analyzeCompileCommand(
  entry: CompilationDatabaseEntry,
): CompileCommandSummary {
  const arguments_ =
    entry.arguments ?? (entry.command ? shellSplit(entry.command) : []);
  const paths = includeSearchPaths(arguments_, entry.directory);
  const defines: string[] = [];
  const forcedIncludes: string[] = [];
  const responseFiles: string[] = [];
  let language: string | undefined;
  let standard: string | undefined;
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "-x" && arguments_[index + 1]) {
      language = arguments_[++index];
    } else if (argument.startsWith("-x") && argument.length > 2) {
      language = argument.slice(2);
    } else if (argument.startsWith("-std=")) {
      standard = argument.slice(5);
    } else if (argument === "-D" && arguments_[index + 1]) {
      defines.push(arguments_[++index]);
    } else if (argument.startsWith("-D") && argument.length > 2) {
      defines.push(argument.slice(2));
    } else if (argument === "-include" && arguments_[index + 1]) {
      forcedIncludes.push(arguments_[++index]);
    } else if (argument.startsWith("-include") && argument.length > 8) {
      forcedIncludes.push(argument.slice(8));
    } else if (argument.startsWith("@") && argument.length > 1) {
      responseFiles.push(argument.slice(1));
    }
  }
  return {
    compiler: arguments_[0],
    language,
    standard,
    includePaths: paths.user,
    systemIncludePaths: paths.system,
    quoteIncludePaths: paths.quote,
    defines: [...new Set(defines)],
    forcedIncludes: [...new Set(forcedIncludes)],
    responseFiles: [...new Set(responseFiles)],
  };
}

export function renderProjectDiagnosticsText(
  report: ProjectDiagnosticsReport,
): string {
  const lines = [
    "C Insight Project Diagnostics",
    `Generated: ${report.generatedAt}`,
    `Workspace trusted: ${report.workspaceTrusted}`,
  ];
  if (report.extension) {
    lines.push(
      "",
      `Extension: ${report.extension.name} ${report.extension.version}`,
      `Developer: ${report.extension.developer}`,
      `License: ${report.extension.license}`,
      `VS Code: ${report.extension.vscodeVersion}`,
      `Node: ${report.extension.nodeVersion}`,
      `Host: ${report.extension.platform} ${report.extension.architecture} · ${report.extension.remoteName ?? "local"} · ${report.extension.extensionMode}`,
    );
  }
  lines.push(
    "",
    `${analysisEngineDisplayName(report.analysisEngine ?? "clangd")}: ${report.clangd.state}`,
    `Executable: ${report.clangd.executable}`,
    `Version: ${report.clangd.version ?? "unknown"}`,
    `${report.analysisEngine === "microsoft" ? "Provider index" : "Background index"}: ${report.clangd.indexStatus}${report.clangd.indexProgress ? ` (${report.clangd.indexProgress})` : ""}`,
    "",
    `Compilation database: ${report.analysisEngine === "builtin" ? "not used" : report.compilationDatabase.path ?? "not found"}`,
  );
  if (report.sourceIndex) lines.push(`Source index: ${report.sourceIndex.files} files, ${report.sourceIndex.symbols} symbols, ${report.sourceIndex.occurrences} occurrences; parsed ${report.sourceIndex.parsed}, reused ${report.sourceIndex.reused}, skipped ${report.sourceIndex.skipped}; ${report.sourceIndex.parseErrorFiles} files with syntax recovery.`);
  if (report.sourceIndex?.cacheMode) lines.push(`Source index storage: ${report.sourceIndex.cacheMode}${report.sourceIndex.cacheFile ? ` (${report.sourceIndex.cacheFile})` : ""}`);
  if (report.sourceIndex?.updateMode) lines.push(`Source index update: ${report.sourceIndex.updateMode}; checked ${report.sourceIndex.checked ?? 0}; persistence ${report.sourceIndex.persistence ?? "idle"}`);
  const { progress, timings, heap, protection } = report.sourceIndex ?? {};
  if (heap) lines.push(`Last query worker heap sample (bytes): ${heap.used} / ${heap.limit}`);
  if (protection) lines.push(`Index protection: ${protection.kind} during ${protection.operation}; skipped tokens: ${protection.skipped ?? 0}`);
  if (report.sourceIndex?.maximumBytes !== undefined) {
    const { modelBytes, maximumBytes, budgetSkippedBytes } = report.sourceIndex;
    lines.push(`Source model bytes: ${modelBytes ?? 0} / ${maximumBytes}; omitted models: ${budgetSkippedBytes ?? 0}`);
  }
  if (progress) {
    const files = progress.files;
    lines.push(`Source index progress: ${progress.operation} / ${progress.phase}; ${progress.elapsedMs} ms` +
      (files ? `; processed ${files.completed}/${files.total ?? "?"}; parsed ${files.parsed}, reused ${files.reused}, skipped ${files.skipped}` : ""));
  }
  if (timings?.build) lines.push(`Last index ${timings.build.operation}: ${timings.build.elapsedMs} ms; completed at ${timings.build.completedAt}`);
  if (timings?.checkMs !== undefined) lines.push(`Last full index check: ${timings.checkMs} ms`);
  if (timings?.incrementalMs !== undefined) lines.push(`Last incremental update: ${timings.incrementalMs} ms`);
  if (report.sourceIndex?.generation !== undefined) lines.push(`Source index generation: ${report.sourceIndex.generation}; available ${Boolean(report.sourceIndex.available)}; updating ${Boolean(report.sourceIndex.updating)}; pending ${Boolean(report.sourceIndex.pendingChanges)}`);
  if (report.sourceIndex?.updateError) lines.push(`Source index update error: ${report.sourceIndex.updateError}`);
  if (report.sourceIndex?.encodings) lines.push(`Source encodings: ${Object.entries(report.sourceIndex.encodings).map(([encoding, count]) => `${encoding}=${count}`).join(", ")}; guessed ${report.sourceIndex.guessedFiles ?? 0}; configured fallback ${report.sourceIndex.encodingFallbacks ?? 0}`);
  if (report.sourceIndex?.encodings) lines.push(`GB18030 fallback: ${report.sourceIndex.gb18030Files ?? 0}; manually decoded: ${report.sourceIndex.manualEncodingFiles ?? 0}`);
  if (report.sourceIndex?.skipReasons) lines.push(`Source index skips: ${Object.entries(report.sourceIndex.skipReasons).map(([reason, count]) => `${reason}=${count}`).join(", ") || "none"}`);
  if (report.sourceIndex?.cacheWarning) lines.push(`Source index cache warning: ${report.sourceIndex.cacheWarning}`);
  if (report.microsoftProvider) {
    lines.push(
      `Microsoft C/C++ status: ${report.microsoftProvider.state}`,
      `C_Cpp.intelliSenseEngine: ${report.microsoftProvider.intelliSenseEngine}`,
      `Known Provider conflicts: ${report.microsoftProvider.conflicts.join(", ") || "none"}`,
      `Provider evidence: ${report.microsoftProvider.detail}`,
    );
  }
  if (report.microsoftCallers) {
    lines.push(
      `Microsoft Callers mode: ${report.microsoftCallers.mode}`,
      `Microsoft Callers evidence: ${report.microsoftCallers.queriedNodes} queried nodes, ${report.microsoftCallers.references} references, ${report.microsoftCallers.mappedReferences} mapped references, ${report.microsoftCallers.unmappedReferences} unmapped references, ${report.microsoftCallers.callerFunctions} caller functions`,
    );
  }
  if (report.microsoftCallees) {
    lines.push(
      `Microsoft Callees evidence: ${report.microsoftCallees.queriedNodes} queried nodes, ${report.microsoftCallees.successful} successful, ${report.microsoftCallees.failed} failed, ${report.microsoftCallees.cancelled} cancelled, ${report.microsoftCallees.empty} empty, ${report.microsoftCallees.callees} callees, ${Math.round(report.microsoftCallees.averageDurationMs)} ms average, ${Math.round(report.microsoftCallees.maximumDurationMs)} ms maximum`,
    );
  }
  if (report.compilationDatabase.source) {
    lines.push(`Database source: ${report.compilationDatabase.source}`);
  }
  if (report.compilationDatabase.entries !== undefined) {
    lines.push(`Database entries: ${report.compilationDatabase.entries}`);
  }
  if (report.compilationDatabase.error) {
    lines.push(`Database error: ${report.compilationDatabase.error}`);
  }
  if (report.currentFile) {
    lines.push(
      "",
      `Current file: ${report.currentFile.path}`,
      `File kind: ${report.currentFile.kind}`,
      `Command source: ${report.currentFile.commandSource}`,
    );
    if (report.currentFile.inferredFrom) {
      lines.push(`Candidate inferred from: ${report.currentFile.inferredFrom}`);
    }
    if (report.currentFile.workingDirectory) {
      lines.push(`Working directory: ${report.currentFile.workingDirectory}`);
    }
    if (report.currentFile.compileCommand) {
      lines.push(`Compile command: ${report.currentFile.compileCommand}`);
    }
    if (report.currentFile.fallbackFlags) {
      lines.push(
        `Fallback flags: ${report.currentFile.fallbackFlags.join(" ") || "none"}`,
      );
    }
    const command = report.currentFile.command;
    if (command) {
      lines.push(
        `Compiler: ${command.compiler ?? "unknown"}`,
        `Language: ${command.language ?? "compiler default"}`,
        `Standard: ${command.standard ?? "compiler default"}`,
        `User include paths (${command.includePaths.length}): ${command.includePaths.join(", ") || "none"}`,
        `System include paths (${command.systemIncludePaths.length}): ${command.systemIncludePaths.join(", ") || "none"}`,
        `Quote include paths (${command.quoteIncludePaths.length}): ${command.quoteIncludePaths.join(", ") || "none"}`,
        `Defines (${command.defines.length}): ${command.defines.join(", ") || "none"}`,
        `Forced includes (${command.forcedIncludes.length}): ${command.forcedIncludes.join(", ") || "none"}`,
        `Response files (${command.responseFiles.length}): ${command.responseFiles.join(", ") || "none"}`,
      );
    }
  }
  lines.push(
    "",
    `Diagnostics: ${report.diagnostics.errors} errors, ${report.diagnostics.warnings} warnings, ${report.diagnostics.information} information, ${report.diagnostics.hints} hints`,
    `Missing includes: ${report.diagnostics.missingIncludes}`,
  );
  for (const diagnostic of report.diagnostics.currentFileMessages) {
    lines.push(
      `Line ${diagnostic.line} [${diagnostic.severity}]: ${diagnostic.message}`,
    );
  }
  if (report.runtime) {
    const scheduler = report.runtime.scheduler;
    const requests = report.runtime.requests;
    lines.push(
      "",
      "Runtime performance:",
      `Scheduler: ${scheduler.active} active, ${scheduler.queued} queued, peak ${scheduler.peakActive}`,
      `Requests: ${scheduler.submitted} submitted, ${scheduler.completed} completed, ${scheduler.failed} failed, ${scheduler.coalesced} coalesced, ${scheduler.cancelledBeforeStart} cancelled before start`,
      `Timing: ${requests.measured} measured, ${Math.round(requests.averageDurationMs)} ms average, ${Math.round(requests.maximumDurationMs)} ms maximum, ${requests.slow} slow`,
      `Outcomes: ${requests.failed} failed, ${requests.cancelled} cancelled`,
    );
    if (requests.lastSlowMethod) {
      lines.push(
        `Last slow request: ${requests.lastSlowMethod} (${Math.round(requests.lastSlowDurationMs ?? 0)} ms)`,
      );
    }
    if (requests.last) {
      lines.push(
        `Last semantic request: ${requests.last.method} [${requests.last.engine}/${requests.last.outcome}] ${Math.round(requests.last.durationMs)} ms${requests.last.providerActivationDurationMs === undefined ? "" : `; Provider activation ${Math.round(requests.last.providerActivationDurationMs)} ms`}`,
      );
    }
    for (const [method, value] of Object.entries(requests.byMethod)) {
      lines.push(
        `Method ${method}: ${value.measured} measured, ${Math.round(value.averageDurationMs)} ms average, ${Math.round(value.maximumDurationMs)} ms maximum, ${value.failed} failed, ${value.cancelled} cancelled`,
      );
    }
    for (const [name, value] of Object.entries(report.runtime.counters)) {
      lines.push(`Counter ${name}: ${value}`);
    }
    for (const [name, value] of Object.entries(report.runtime.gauges)) {
      lines.push(`Gauge ${name}: ${value}`);
    }
    for (const [name, value] of Object.entries(report.runtime.limits)) {
      lines.push(`Limit ${name}: ${value}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function redactProjectDiagnosticsReport(
  report: ProjectDiagnosticsReport,
  mode: DiagnosticsReportRedaction,
): ProjectDiagnosticsReport {
  if (mode === "none") {
    return structuredClone(report);
  }
  const redacted = structuredClone(report);
  if (redacted.sourceIndex?.detail) redacted.sourceIndex.detail = "<redacted-source-index-detail>";
  if (redacted.sourceIndex?.cacheFile) redacted.sourceIndex.cacheFile = "<redacted-path>";
  if (redacted.sourceIndex?.protection?.uri) redacted.sourceIndex.protection.uri = "<redacted-path>";
  if (redacted.sourceIndex?.cacheWarning) redacted.sourceIndex.cacheWarning = "<redacted-source-index-cache-warning>";
  if (redacted.sourceIndex?.updateError) redacted.sourceIndex.updateError = "<redacted-source-index-update-error>";
  redacted.clangd.executable = redactPath(redacted.clangd.executable);
  if (redacted.compilationDatabase.path) {
    redacted.compilationDatabase.path = "<redacted-path>";
  }
  const current = redacted.currentFile;
  if (current) {
    current.path = "<redacted-path>";
    current.workingDirectory = current.workingDirectory
      ? "<redacted-path>"
      : undefined;
    current.inferredFrom = current.inferredFrom
      ? "<redacted-path>"
      : undefined;
    current.compileCommand = current.compileCommand
      ? "<redacted-command>"
      : undefined;
    if (current.command) {
      current.command.compiler = current.command.compiler
        ? redactPath(current.command.compiler)
        : undefined;
      current.command.includePaths = current.command.includePaths.map(
        () => "<redacted-path>",
      );
      current.command.systemIncludePaths =
        current.command.systemIncludePaths.map(() => "<redacted-path>");
      current.command.quoteIncludePaths =
        current.command.quoteIncludePaths.map(() => "<redacted-path>");
      current.command.forcedIncludes = current.command.forcedIncludes.map(
        () => "<redacted-path>",
      );
      current.command.responseFiles = current.command.responseFiles.map(
        () => "<redacted-path>",
      );
      if (mode === "paths-and-defines") {
        current.command.defines = current.command.defines.map(
          (_value, index) => `<redacted-define-${index + 1}>`,
        );
        current.fallbackFlags = current.fallbackFlags?.map(
          () => "<redacted-flag>",
        );
      }
    }
  }
  return redacted;
}

function redactPath(value: string): string {
  const basename = value.replaceAll("\\", "/").split("/").pop();
  return basename && basename !== value
    ? `<redacted-path>/${basename}`
    : value;
}

export function isMissingInclude(message: string): boolean {
  return [
    /file not found/i,
    /cannot open (?:source|include) file/i,
    /no such file or directory/i,
    /pp_file_not_found/i,
  ].some((pattern) => pattern.test(message));
}

export function emptyDiagnosticCounts(): DiagnosticCounts {
  return {
    errors: 0,
    warnings: 0,
    information: 0,
    hints: 0,
    missingIncludes: 0,
  };
}
