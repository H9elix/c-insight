# Privacy

C Insight is developed by `H9elix` and does not implement telemetry, analytics, advertising, account tracking, or automatic source-code upload.

In clangd mode, semantic analysis runs in the same local, SSH, WSL, or container extension environment as C Insight; document content and language requests reach that process through LSP. In Microsoft mode, C Insight queries the installed Microsoft C/C++ language service through public VS Code Provider commands. C Insight has no external analysis service.

In Built-in Index mode (`cInsight.engine: builtin`), bundled WASM parses source in a worker in that same extension host, without contacting an external language provider or downloading runtime files. Compressed indexes of disk-source symbols, signatures, scopes, absolute file paths and occurrence locations are saved as `.c-insight/index/builtin-<workspace hash>.json.gz` in the project; multi-root workspaces use their first folder. An unavailable or unwritable local project uses memory only, without a private-storage fallback. Old engine-named or workspace-private snapshots are not discovered, migrated or automatically deleted. Unsaved source remains in an in-memory overlay and is not written to the index snapshot. Cached names and signatures remain after an editor is closed. A local ignore file is created without replacing existing rules; inspect exclusions and cache contents before sharing or archiving a project, and close its window before deleting the index directory.

The C Insight output channel uses workspace-relative paths and session-local aliases for external files. Debug logging is opt-in through `cInsight.logLevel`. Logs can reveal workspace file names, activity and timings. Review them before sharing. C Insight does not upload these logs or maintain a separate log archive. The independent clangd channel may contain commands and absolute paths.

Project Diagnostics reports may contain filesystem paths, compile commands, include paths, macro definitions, diagnostics, software versions, and aggregate runtime counters. Before copying or exporting a report, configure `cInsight.diagnostics.reportRedaction` as needed and inspect the result.

Built-in Index disk snapshots are saved asynchronously after in-memory updates. Pending writes coalesce and capture one disk-model generation; unsaved overlays are excluded. An unfinished or superseded write does not replace the previous complete snapshot. Normal deactivation attempts a bounded flush, and reopening reconciles cached models against source files.

Workspace Session Restore stores bounded browsing state in VS Code workspace storage. Bookmarks are also stored in VS Code workspace storage. Explicit exports are written to the location selected by the user.

C Insight records completion of engine selection in VS Code extension state. Confirmed engine choices are saved in the selected workspace or user settings. Built-in Index approval and muted prompts use VS Code workspace storage, keyed by a hash of the ordered folder URIs. Deferring a build creates no project index files.

Ignored Built-in Index warnings store the file URI and skip reason in the same workspace storage. File size exceptions store the URI and approved byte limit there and in the project snapshot's compatibility key. Manage or remove either rule in Project Diagnostics. Diagnostic exports include aggregate skip counts and model sizes rather than the list of skipped files. Confirmed workspace limit increases update workspace settings.

VS Code, Remote extensions, clangd, the operating system, and any separately installed extensions have their own data-handling behavior and are outside the C Insight privacy boundary.

Search & Replace scans text in the extension environment. Queries, results, checkboxes, result-window snapshots and replacement diffs stay in memory for the extension session and are not sent to an analysis engine or stored in settings. Old result windows retain their original query until closed. Confirmed replacements use VS Code document edits and do not automatically save files.

Disk and buffer searches use the bundled ripgrep executable in that same environment. It receives selected search roots or file paths and query options; unsaved text is passed through standard input. It does not load user ripgrep configuration or run preprocessors, and makes no runtime network downloads. C Insight validates native match positions against source snapshots and checks content hashes before navigation or replacement.
