# C Insight User Guide

This guide applies to C Insight `0.25.17`. Start with the sixteen functional views, then use the layout, shared-interaction, update and configuration sections as needed. Source, issues and releases are at [github.com/H9elix/c-insight](https://github.com/H9elix/c-insight).

Reading guide:

1. [Requirements and language](#prerequisites)
2. [Quick start and opening views](#quick-start)
3. [Functional views](#functional-views)
4. [View layout and combinations](#layouts)
5. [Shared navigation and browsing tools](#shared-interactions)
6. [Update logic and resource use](#update-model)
7. [Configuration and commands](#configuration)
8. [Diagnostics, privacy and limits](#diagnostics-and-privacy)
9. [Complete command reference](#command-reference)

<a id="prerequisites"></a>

## 1. Requirements and language

### 1.1 Environment and analysis engines

On first use without an explicit engine, opening C/C++ source or requesting analysis offers **C Insight: Select Analysis Engine…**. Cancel to browse files or search text without starting clangd. Use the yellow status item to choose later. Save to **This Workspace Only** by default or explicitly **Set as User Default** and reload the window. Without a folder only the user option is available. Existing settings keep their VS Code precedence; other projects use the user default or clangd.

Use VS Code 1.95 or newer. Managed clangd is the default engine; clangd 20 or newer is recommended for complete Call Hierarchy support. Microsoft mode requires Microsoft C/C++ in the same extension host. For WSL, SSH and containers, install C Insight and the engine where the source lives. Provide a real compile_commands.json whenever possible.

Set `cInsight.engine` to `builtin` and reload to use the bundled C/C++ source index without installing a compiler, language server or npm. It provides basic symbols, definitions, declarations, references and source-derived call relationships. Both conditional branches can be included; macro expansion, overload/template semantics and Type Hierarchy are not provided. Code Preview highlights C/C++ with bundled TextMate grammars, including in WSL and SSH sessions. After indexing, the editor uses syntax-derived semantic tokens to distinguish parameters, variables, functions, fields, macros and types. Set colors with `editor.semanticTokenColorCustomizations` and enable or disable the editor layer with `editor.semanticHighlighting.enabled`. The index does not provide compiler diagnostics.

Outline, breadcrumbs and Go to Symbol in Editor (Ctrl+Shift+O) work on the current document even before you build a project index. After indexing, Ctrl+click a symbol to navigate, use Alt+F12 to peek, or right-click to go to a declaration, find references or show Call Hierarchy. VS Code chooses how to present multiple definitions. The C Insight F12 shortcut opens the first definition. Hover shows the signature; highlights follow the same symbol in the current file without distinguishing reads from writes. Ctrl+T searches up to 1,000 workspace symbol results per query. Both directions include direct calls and explicit function references, such as taking a function address or registering a callback.

Type an identifier or press Ctrl+Space to complete names. The first 200 suggestions prioritize visible locals and parameters, then current-file and project names. Type more characters to narrow the list. Members after `.`, `->` or an indexed expression such as `table[i].` use declared types. Simple C++ `::` qualifiers are supported. Suggestions show a signature and source file and insert only the name.

If a known external clangd or Microsoft C/C++ service is active and enabled in any workspace folder, native editor integration pauses for the workspace. Check **Project Diagnostics → Native editor features** for the reason. C Insight's own views continue using the built-in index. Disabling the conflicting service restores the native providers; ignoring the notification only hides the reminder.

The Settings label is **Built-in Index** and its JSON value is `builtin`. Only `clangd`, `microsoft` and `builtin` are accepted. An old `tree-sitter` value or another invalid value produces an error instead of starting clangd. If changed to an invalid value while running, the active engine remains in use; correct the setting and Reload Window. C Insight does not rewrite settings. Old engine-tagged browsing sessions are not restored; bookmarks retain their independent storage.

For known element types, `p[i].id` and `ctrl->items[i].id` resolve to the same field when the elements share that field. In `p[i].id = id`, the field and a same-named parameter have separate references.

When you reopen a project, the Built-in Index checks files on demand and reuses unchanged models. If a previously approved project has no usable snapshot, choose **Rebuild Index** to start scanning. Choose **Rebuild Later** or dismiss the notification to keep browsing local document symbols without a project scan. Click the yellow **C Insight: Rebuild needed** status item to rebuild or switch engines.

For indexed function-like macros, a direct unqualified `MACRO(...)` invocation takes precedence over same-name local variables. Variable declarations, bare reads/writes and parenthesized function-pointer calls retain lexical binding. Macro identity is preserved rather than replaced by the expanded function. This rule uses existing index candidates; it does not evaluate include visibility, `#undef` or conditional branches.

After source saves, creates, deletes or renames, the next analysis demand starts reconciliation in a separate builder thread. Ordinary queries keep using the last committed index while updates are prepared; a single-file save does not rebuild the whole index. Commit invalidates query caches without repainting existing views or starting automatic queries. The next deliberate cursor movement, node expansion or query uses the new generation. The status bar explains potentially stale results; Project Diagnostics separates availability, generation, background updates and cache persistence. Selecting a result whose source fingerprint has changed requires refreshing rather than navigating to an obsolete line. Dirty editor text takes precedence and cannot be overwritten by a disk commit. Manual C Insight Refresh retains the current display and waits for fresh data. With no available index, requests wait for the first committed generation; compatible warm caches can serve queries while reconciliation continues. Workspace/range configuration changes also wait for the new context. Without analysis demand, source notifications do not start an additional scan.

The status bar shows `C Insight: Indexing` followed by a percentage while processing files or a phase name when the total is unknown. Hover for the phase, elapsed time, parsed/reused/skipped counts and availability of the previous index. Manual updates and rebuilds use the same status bar without a persistent progress notification. Incremental activity appears only after one second. After completion, the first line of the tooltip shows the engine, the last successful build or rebuild timestamp in the extension host’s local time zone, and its duration. Later checks and incremental updates have separate timings. Times are kept for the current window and index scope and stop when the index becomes queryable, before background snapshot storage.

**Update Built-in Index** rechecks all workspace roots and reuses unchanged models. **Force Rebuild Built-in Index…** confirms before rereading and reparsing every included file with a fresh parser and new query tables, regardless of timestamps or content hashes. Both commands are available from the Command Palette and the Built-in Index section of Project Diagnostics. They keep the previous index queryable and retain existing views, pins, filters and scroll. Progress finishes at the in-memory commit; snapshot persistence continues in the background. Duplicate maintenance requests coalesce, a rebuild follows an active update batch, and file notifications are retained. Scope changes invalidate the request; task failure retains the previous generation, while per-file skips still follow encoding and budget rules. Diagnostics reports `full` versus `rebuild`, counts and memory-only storage. C Insight Refresh additionally re-queries current results; refreshing Project Diagnostics only updates its presentation.

Maintenance controls follow the running engine, not settings awaiting Reload Window. clangd has one visible **Restart clangd** action, which restarts the process without promising to clear its disk index. The duplicate Restart Background Indexing entry is hidden; its compatibility ID `cInsight.index.refresh` forwards to Update Index for Built-in Index, Restart clangd for clangd, and the existing reload notice for Microsoft. With no workspace, open a folder before using index maintenance. See the [source-index guide](builtin-index.zh-CN.md) for cache and capability details.

Loaded call branches retain their display after a commit. Collapsing and expanding a branch again re-queries it if the index generation changed, releasing the replaced subtree's node budget; same-generation results remain cached. Description or pin-state repaints do not trigger this query. If the selected call node's own file changed, refresh the call root before expanding it.

Background snapshot writes are coalesced with a 750 ms quiet delay, yield to queries and include only committed disk models. Pending, Saving and Saved describe persistence rather than whether queries are available. Normal deactivation attempts a final flush for up to two seconds. A failed build retains the committed index and can be retried by a new file change or explicit Refresh. Both workers have heap protection; staged models and temporary posting tables increase peak memory, and background work still competes for CPU and disk. Bookmarks and Navigation History keep their own saved-position rules.

The status bar tooltip and Project Diagnostics show the last query worker heap sample separately from the model budget. A yellow warning indicates that expensive tokens fell back to syntax coloring or a task stopped to protect the index. Click the status bar to review source exclusions, inspect the log or dismiss the warning. If the worker exits, click the red status item and choose **Restart Built-in Index Worker**. C Insight checks the saved snapshot and asks before rebuilding a missing or incompatible index.

When you first open C/C++ code or request analysis in a new project, choose **Build Index**, **Not Now** (ask again next session), **Don't Ask Again for This Project** or **Switch Analysis Engine…**. You can still use Document Symbols for the current file, Project Files, text search and bookmarks. Click the yellow **C Insight: No index built** item or run **Update Built-in Index** to start later. Confirmation applies to the current ordered workspace roots. Projects with a compatible snapshot or previous approval update on demand.

A worker decodes source using each resource's `files.encoding`, optional `files.autoGuessEncoding` and `files.candidateGuessEncodings`, then saves versioned compressed disk models under `.c-insight/index/` in the project; multi-root workspaces use the first folder for the aggregate index. An unwritable or unavailable local project uses memory only, without saving elsewhere. Only `builtin-<workspace hash>.json.gz` snapshots with the current `c-insight-builtin-…` schema are read. Old Tree-sitter-named and workspace-private snapshots are not discovered, migrated or deleted. Later queries reconcile filesystem changes and reuse unchanged models. Unsaved buffers override disk models in memory and are never saved in the snapshot. Project Diagnostics shows parsed/reused/skipped files, symbols, occurrences, syntax recovery, cache path and persistence warnings; the status bar counts all unignored non-binary omissions as one warning. Syntax limitations, binary files and ignored warnings are informational. Successful maintenance uses a normal completion notification. Empty reference and call results can still indicate incomplete coverage. Cache or update failures remain warnings when the index is usable; an unavailable engine is an error. Internal index files stay out of Project Files and source discovery; workspace text search excludes them when ignore rules are enabled. Close the project window before deleting `.c-insight/index/` to clear the cache. Snapshots contain absolute paths and are not portable databases. See the [detailed source-index guide](builtin-index.zh-CN.md) for configuration and cache details.

Click the warning for the applicable actions in this order: **Review Index Budget**, **Review File Size Limit**, **Resolve Decoding Failures**, then **Review Skipped Files**. The first three open Quick Picks for outstanding warnings. Select individual oversized files for exceptions, assign an encoding to selected files or retry them. When automatic UTF-8 decoding fails without a BOM or UTF-16 signature, you can enable GB18030 fallback for a scope containing legacy Chinese sources.

To inspect all omissions, choose **Review Skipped Files**. In **Project Diagnostics → Built-in Index → Skipped files**, expand a reason and select a file to see remedies, copy its path, retry it or ignore the warning for this workspace, file and reason. Ignored files remain eligible for indexing. Select **Restore This Warning** for a current omission or use **Manage Ignored Warnings…** to remove an old rule.

For multiple files, select **Batch Process Skipped Files…** under **Built-in Index**. Choose an action, filter by file name, path or reason, then check individual rows or select all matches across pages and press Enter. You can ignore or restore warnings, retry files, copy absolute paths (one per line), or grant or remove size exceptions. A single confirmation applies the individual limits and updates the index once. Both rule managers also support multiple selections. The summary counts selections that no longer apply separately.

For an oversized file, approve a size exception rounded up to the next whole MiB for its path, or increase the workspace limit (1–16 MiB). **Manage File Size Exceptions…** restores the workspace limit. Exceptions may exceed 16 MiB but still count toward the model budget (16–1024 MiB). Large files can exhaust worker memory. Only actual omissions trigger budget warnings. The budget Quick Pick shows the estimated budget with 20% headroom, rounded up to a multiple of 16 MiB. Select **Increase Index Budget…** or **Check Index Exclusions** there. At 1024 MiB only the exclusions option is available. Files without a measured model are not included in the estimate. To raise a limit, first choose **This Workspace Only** or **Set as User Default** in the Quick Pick, then enter a value in MiB. Press Enter to save or Esc to cancel either step. A notification shows the saved entry and the effective value and source in this project. **OK** dismisses the notification without interrupting indexing. **Open Settings (JSON)** opens the settings file.

Changing the effective budget updates a running index automatically. If the higher budget requires a larger heap, C Insight replaces the index worker and rechecks the project without reloading the window. The status bar tooltip and Project Diagnostics show the current pass’s usage and limit as indexing progresses. Full passes count accepted models from zero, including reused models. Incremental updates adjust existing usage for deletions and replacements. After the pass, the display returns to the last committed usage and limit. The tooltip also shows the configuration source and any pending limit. A workspace override takes precedence over the user default. Changing a shadowed value does not cause a scan. Changing a budget before consenting to build an index does not start one.

By default, Built-in Index checks byte order marks and UTF-16 patterns before guessing. Automatic guessing samples up to 64 KiB and requires a supported candidate scoring at least 20/100. Otherwise the index uses `files.encoding`. Project Diagnostics shows how files were decoded and which files were skipped.

For mixed UTF-8 and GBK projects, keep `files.encoding` set to `utf8` and enable `cInsight.builtin.gb18030Fallback` in **Workspace** settings (default: off). For files without an override, BOM or UTF-16 signature, the index validates the entire file as UTF-8 first. If that fails, it tries GB18030 and checks that re-encoding reproduces the original bytes. If both encodings are valid, UTF-8 wins. Check for a folder-level override if changing the user setting has no effect.

In **Project Diagnostics → Built-in Index**, select a skipped file and choose **Set Index Encoding…**, or use **Batch Process Skipped Files… → Set Index Encoding for Selected Files…**. To correct files already indexed, use **Set Index Encoding for Project Sources…**. **Manage Index Encoding Overrides…** lets you change or remove workspace rules with **Restore Automatic Detection**. This updates the index without converting files.

When Code Preview or navigation first loads a file, VS Code 1.95–1.99 uses the editor's encoding settings. Starting with VS Code 1.100, C Insight requests the encoding recorded in the index when available. C Insight reuses already loaded documents without changing their contents. If you see an encoding mismatch, back up any unsaved edits, click the encoding in the status bar, choose **Reopen with Encoding**, select the suggested encoding and refresh the results.

For GitHub downloads, choose a platform-specific VSIX when available: Windows uses `win32-x64` or `win32-arm64`; Linux uses `linux-x64`, `linux-arm64` or `linux-armhf` (32-bit ARM); macOS uses `darwin-x64` (Intel) or `darwin-arm64` (Apple Silicon). Each contains only its native search executable. The `universal` package contains all twelve bundled native variants; a VSIX with no platform suffix is also Universal. Choose according to the extension host: Windows with x64 WSL needs `linux-x64`, while an ARM64 Linux SSH host needs `linux-arm64`. Verify your downloaded VSIX against its entry in `SHA256SUMS`. Universal is a packaging choice, not support for browser-only VS Code or every possible OS.

### 1.2 Display language

C Insight follows the VS Code display language: Simplified Chinese for zh-cn and English as the fallback. Run Configure Display Language and reload to change it. Symbol names, paths, command IDs and raw engine logs remain untranslated.

<a id="quick-start"></a>

## 2. Quick start and opening views

### 2.1 Start browsing

Open **C Insight: Getting Started** from the Command Palette or **C Insight: About** to revisit the six-step VS Code walkthrough. **C Insight: Open User Guide** opens the full manual in your display language.

Open a C/C++ folder or multi-root workspace and choose an engine. Reload when prompted. For clangd, provide a `compile_commands.json` when possible. For Built-in Index, select **Build Index** when ready. For Microsoft C/C++, enable IntelliSense in the extension host. Run **C Insight: Check Project Setup** to see the next action or open Project Diagnostics.

Put the editor cursor on a symbol, open the required views, single-click a result to preview it and double-click to open its exact location.

### 2.2 Find a view

Run **C Insight: Open View…** from the Command Palette, a C/C++ editor's context menu or the **…** menu on a C Insight view or combined pane. The searchable picker lists 16 independent views with short purposes, up to four enabled combined views with their custom names and slot numbers, and actions to create/manage combinations. Search matches names, English aliases and purposes. Highlighting or cancelling opens nothing; accepting an independent view opens its native pane, not a combined presentation of that feature. Selecting a combination opens that exact slot. With no combinations, Manage offers to create one; Create uses the existing four-slot limit.

A nonmodal one-time tip appears when any independent or enabled combined pane first becomes visible, including a restored pane or History/Bookmarks. Activating the extension, opening only a source file, or opening only the picker does not trigger it. Dismissal is remembered in the extension host/profile's global state, without per-version resets or synchronization; local, WSL and SSH hosts keep separate records. Existing installations receive the tip once too. Its **Open Views…** action opens the same picker without moving other panes.

<a id="functional-views"></a>

## 3. Functional views

The sixteen independent views are listed below. Combined layouts, graphs, shared interactions and update scheduling have separate sections.

<a id="view-context"></a>

### 3.1 Context

Context summarizes the selected symbol: name, qualified name, signature, definitions/declarations and available relationship counts. Base information appears first; deferred References and call counts follow when those details are requested. Pinning Context pauses the automatic cursor-follow chain, while explicit queries remain available.

<a id="view-preview"></a>

### 3.2 Code Preview

#### 3.2.1 Definitions and source context

The content uses a single header row above the source: preview type, symbol, filename and target line share the row with the existing toolbar. Duplicate path or type titles are omitted. Hover over the header for full paths; narrow views prioritize the file location and truncate names as needed. The target line label does not change while scrolling. Toolbar actions remain available in a locally scrollable strip; keyboard focus reveals the button without scrolling the source or its parent view.

For callable symbols, Code Preview and both Callers/Callees roots prefer a provider definition distinct from the declaration. The Call Hierarchy query retains its original opaque provider item even when the displayed root points to the implementation. A declaration fallback is shown while no distinct definition is available; clangd index completion or bounded definition-only retries upgrade an untouched, unlocked, and unpinned preview without clearing loaded branches. After preview interaction, the other views may still accept that upgrade, but Code Preview waits for a new editor target or explicit refresh.

When following the editor cursor, selecting a definition or declaration in Context, or following a symbol inside Code Preview, use `‹` and `›` to cycle within the current candidate group. Click `1/3 ▾` to filter the list by name, scope or path. A single candidate keeps the list button but hides the arrows. Click a row or press Enter to preview it, Esc to cancel, or use the row button to open it in the editor. Manual switching works while locked and leaves the editor cursor, Callers, Callees and References alone. The separate `←` and `→` buttons share the Navigation History cursor. Use the pin to lock the preview. The Copy menu offers selected text or the loaded snippet, the absolute path, or the path with the target line. Click outside the view to dismiss the menu, or press Esc to return to the Copy button. The rightmost information icon shows load status.

The picker groups candidate definitions, declarations and other workspace symbols with the same name. A check marks the previewed location. Each group has its own counter, so `1/1 ▾` can still lead to other groups. Locations with the same file and start position appear once. Opening the picker shows known locations immediately and requests workspace symbols from the active engine. Exact, case-sensitive names match: another file's private `init` can appear, but `init_device` cannot. Additional matches are ordered by path and line. They are useful for comparison, not necessarily targets of the original call. Coverage depends on the engine's index and build configuration. If loading fails, existing entries remain usable; reopen to retry.

#### 3.2.2 Scrolling and buffered loading

Code Preview prepares one `loadBatchLines` source buffer on each available side of a fresh target before showing it. Its first layout stays hidden until the original `linesBefore` position has been applied, so the target and scrollbar appear in their final initial positions. Additional context is prefetched within one viewport of a loaded edge. A wheel gesture that nevertheless reaches an unloaded edge is retained and applied after insertion as a fallback. Actual `scrollTop` movement selects the loading direction; inserted or trimmed rows preserve the visible anchor and horizontal position.

Hover over the header's information icon (ⓘ) for the loaded line range, total line count and file-boundary status. There is no separate bottom status row. The icon shows activity during context loading; failures show a warning and “Loading failed”, with the full error in the tooltip and an accessible announcement. Status changes keep the header height fixed and do not shift source code.

#### 3.2.3 Explicit preview ownership

An explicit tree, history, graph, or in-preview selection temporarily owns Code Preview. Scrolling or pressing the pointer inside the preview does the same, so delayed context details or a later declaration-to-definition upgrade cannot reset source that is already being read. Repeated publications of the exact same URI and range update metadata without rebuilding the Webview. Pending reference details, call counts, and preferred-definition retries may still update their own views. Deliberate mouse or arrow-key movement in the editor, or an explicit refresh/query, lets the newer context reclaim Code Preview. Merely revealing another C Insight view does not reclaim it, and Lock Preview remains the stronger rule.

#### 3.2.4 Semantic coloring and palettes

<a id="code-preview-colors"></a>

Set `cInsight.codePreview.colorScheme` to `"theme"` (default), `"fixed-dark"`, `"fixed-light"` or `"source-dark"`. Theme mode maps token categories to public VS Code color variables and may differ from the editor's final colors. Fixed modes define source background, foreground, gutter and target highlights as well as token colors, independently of the editor theme. The preview header and toolbar still follow VS Code.

Source Dark uses warm gold function definitions, blue parameters, violet members and orange globals. It bolds function, type and macro definitions. Ordinary parameters are upright; readonly symbols are italic.

Run **C Insight: Sync Code Preview Colors to Editor** or enable `cInsight.editor.syncPreviewColors` (default: `false`). The single switch follows VS Code precedence. Commands change it only when needed, in the current workspace. Choosing where to write the native `editor.semanticTokenColorCustomizations` and `editor.tokenColorCustomizations` rules is a separate decision.

Choose **This Workspace Only** (default) for `.vscode/settings.json` or a saved `.code-workspace` file. **User Settings** opens the current profile's settings for confirmation. The effective preview colors in this workspace then affect other projects using that profile. Another workspace must explicitly take over before updating those shared colors.

Run Sync again to change destinations. Confirming restores the previous destination first. If workspace semantic selectors or a TextMate rule array override User rules, review the overrides or change the destination from the warning.

Only text colors, bold and italic follow the preview. Background, gutter and font settings stay unchanged. A light/dark mismatch prompts once per session without changing the selected colors. Switching to `theme` releases fixed colors and follows only explicit `tokenColors` overrides and their inherited roles. Sync works even when the preview is hidden. Engine token coverage and theme-specific rules affect the result. If semantic highlighting is off, the notification links to Settings without enabling it.

Run **C Insight: Restore Original Editor Colors** or turn sync off to restore earlier rules. Rules edited or deleted by hand during sync stay that way. Save or correct invalid workspace settings before retrying a paused sync. **Turn sync off before uninstalling, clearing workspace storage or sharing the settings file**: the selected settings file contains native editor rules, while the backup lives in VS Code extension storage.

`cInsight.codePreview.tokenColors` defaults to `{}` and accepts category overrides. Only opaque six-digit `#RRGGBB` values are accepted; invalid entries fall back to the selected palette with a deduplicated warning. Function and method, or type and class, are separate keys. All 39 keys, preset colors and copyable settings appear below; validation boundaries remain in the [Chinese configuration and validation guide](../validation/code-preview-fixed-colors.zh-CN.md).

A custom base color applies to its subcategories unless a more specific color is set. For example, `globalVariable` overrides `variable` for globals. Scope, function pointers and indirect calls depend on provider data. Indirect calls take precedence over pointer coloring, and file scope takes precedence over static storage. Syntax highlighting also recognizes `goto` labels, `[[nodiscard]]`, `__VA_ARGS__`, member access, escapes and format placeholders.

With Built-in Index, Code Preview uses TextMate to classify the current document, including unsaved edits. It falls back to line-by-line highlighting for files above 2 MiB or when a batch fails or exceeds 250 ms. `cInsight.codePreview.semanticHighlighting` controls the symbol layer for all three engines. Built-in Index overlays its own classifications on the initial and newly loaded lines, with a wait of at most 250 ms or the configured semantic token timeout, whichever is shorter. Turning it off keeps TextMate coloring. Color-setting and theme changes update a dedicated style element without replacing source HTML, clearing token/scroll caches, querying the engine, or changing lock/history state. Hidden views defer style work until shown or ready. Deprecated symbols retain their strikethrough.

##### 3.2.4.1 Default fixed-palette colors

With `cInsight.codePreview.tokenColors` omitted or `{}`, the fixed schemes use the following 39 categories. Theme mode uses public theme variables and has no theme-independent hex table. Classification depends on the engine. Identifiers not classified during lexical fallback use the plain foreground.

| Category key | Meaning | Fixed dark | Fixed light | Source Dark |
| --- | --- | --- | --- | --- |
| `namespace` | namespace | `#4EC9B0` | `#267F99` | `#76BCC0` |
| `type` | type | `#4EC9B0` | `#267F99` | `#62D0B9` |
| `class` | class | `#4EC9B0` | `#267F99` | `#62D0B9` |
| `struct` | struct | `#4EC9B0` | `#267F99` | `#62D0B9` |
| `interface` | interface | `#4EC9B0` | `#267F99` | `#62D0B9` |
| `enum` | enum | `#4EC9B0` | `#267F99` | `#62D0B9` |
| `typeParameter` | typeParameter | `#4EC9B0` | `#267F99` | `#8FD5C2` |
| `function` | function | `#DCDCAA` | `#795E26` | `#E7C279` |
| `method` | method | `#DCDCAA` | `#795E26` | `#E7C279` |
| `variable` | variable | `#9CDCFE` | `#001080` | `#CED6E0` |
| `parameter` | parameter | `#9CDCFE` | `#001080` | `#85CAFF` |
| `property` | property | `#9CDCFE` | `#001080` | `#B7A9EB` |
| `enumMember` | enumMember | `#B5CEA8` | `#098658` | `#B3D98C` |
| `event` | event | `#9CDCFE` | `#001080` | `#B7A9EB` |
| `macro` | macro | `#C586C0` | `#AF00DB` | `#E19BD7` |
| `label` | label | `#C8C8C8` | `#000000` | `#E49CB5` |
| `decorator` | decorator | `#DCDCAA` | `#795E26` | `#CE9BDE` |
| `keyword` | keyword | `#C586C0` | `#0000FF` | `#EF92A9` |
| `string` | string | `#CE9178` | `#A31515` | `#E9AF87` |
| `comment` | comment | `#6A9955` | `#008000` | `#839C8A` |
| `number` | number | `#B5CEA8` | `#098658` | `#AED48B` |
| `operator` | operator | `#D4D4D4` | `#000000` | `#A8B5C6` |
| `functionDefinition` | Function definition | `#FFE495` | `#634414` | `#F8D68A` |
| `methodDefinition` | Method definition | `#F8D68A` | `#704113` | `#F8D68A` |
| `localVariable` | Local variable | `#9CDCFE` | `#001080` | `#CED6E0` |
| `globalVariable` | Global variable | `#FFBA92` | `#924421` | `#FFAC86` |
| `fileVariable` | File-local variable | `#F3A479` | `#934F0C` | `#F4A478` |
| `staticVariable` | Static variable | `#F5A879` | `#8D4910` | `#F4A478` |
| `functionPointer` | Function pointer | `#C0A8FF` | `#6438A5` | `#C1A7F3` |
| `indirectCall` | Indirect call | `#FFD08A` | `#865700` | `#F6CC88` |
| `macroDefinition` | Macro definition | `#EAA4DA` | `#952884` | `#E19BD7` |
| `directive` | Preprocessor directive | `#B693D9` | `#793696` | `#B48ACA` |
| `primitive` | Primitive type | `#75BFFF` | `#125CA1` | `#89AFE3` |
| `modifier` | Declaration modifier | `#89AAE2` | `#345B95` | `#9EAED3` |
| `escape` | Escape sequence | `#D7BA7D` | `#955800` | `#E7C279` |
| `format` | Format placeholder | `#F6CA83` | `#85430D` | `#E7C279` |
| `variadic` | Variadic macro placeholder | `#E6A1C8` | `#8F2865` | `#E19BD7` |
| `memberAccess` | Member and scope access | `#B4C5D9` | `#485971` | `#A8B5C6` |
| `attribute` | Attribute | `#D9B2F3` | `#814487` | `#CE9BDE` |

The source-surface defaults below are not supported `tokenColors` category keys:

| Source element | Fixed dark | Fixed light | Source Dark |
| --- | --- | --- | --- |
| Source background | `#1E1E1E` | `#FFFFFF` | `#161B22` |
| Plain text / unclassified identifiers | `#D4D4D4` | `#000000` | `#C7CED8` |
| Line numbers | `#858585` | `#6E7681` | `#8090A3` |
| Target line background | `#264F78` | `#DCEBFA` | `#24394B` |
| Target line left border | `#007ACC` | `#007ACC` | `#60B9D4` |
| Target symbol background | `#5B4B18` | `#FFF2B2` | `#534327` |
| Target symbol outline | `#D7BA7D` | `#B89500` | `#DDB568` |

##### 3.2.4.2 settings.json examples and reset

Merge these keys into your existing `settings.json`; do not replace unrelated settings. Use workspace `.vscode/settings.json` to affect only this project. These settings do not change the main editor theme. This example deliberately overrides six categories; all other categories retain the selected preset:

```json
{
  "cInsight.codePreview.colorScheme": "fixed-dark",
  "cInsight.codePreview.tokenColors": {
    "function": "#FFD866",
    "method": "#FFD866",
    "variable": "#D4D4D4",
    "property": "#78DCE8",
    "macro": "#AB9DF2",
    "comment": "#808080"
  }
}
```

Function and method are independent; changing variable does not change parameter or property. To use the fixed light defaults without overrides:

```json
{
  "cInsight.codePreview.colorScheme": "fixed-light",
  "cInsight.codePreview.tokenColors": {}
}
```

Use `fixed-dark` for the dark defaults. To restore the original theme mapping, set `colorScheme` to `theme` and `tokenColors` to `{}`. Removing one category key restores only that category to the selected preset.

<a id="view-references"></a>

### 3.3 References

References lists symbol uses with definition/declaration, call, read/write, address and macro-related classification. Group by file, directory, enclosing function, reference type, confidence or evidence; filter scope and text, page results, pin the target and export the filtered list. Press Ctrl+F (Cmd+F on macOS) to filter all returned references before paging, including collapsed groups and rows not yet displayed. The search uses source text, paths and available classifications. The expand/collapse toggle applies to displayed groups and is hidden in Flat mode.

Set `cInsight.references.autoExpandGroups` to `true` to initially expand every result group in File, Directory, Function, Reference Type, Confidence, and Evidence Source grouping modes. It defaults to `false`, so groups initially remain collapsed; Flat mode has no groups. Setting changes immediately republish the current tree, and manual Expand All and Collapse All remain available. These already materialized rows issue no additional analysis-engine request.

<a id="view-callers"></a>

### 3.4 Callers

#### 3.4.1 Exact caller locations

Local initializers, including static locals, belong to the enclosing function. In `int value = target();` inside `run`, the caller is `run`. A global initializer such as `ops = { .fn = target }` belongs to `ops`.

For a local variable or parameter, the first row, **run · Definition**, points to the variable itself. Expand it to find callers of `run`, even if the variable is unused. Only actual uses appear below it and count toward the node budget and exported relations.

Callers follows incoming relations and previews the exact use, not merely the caller definition. Roots prefer an implementation; independent declarations are shown before call occurrences. When clangd supplies no local root, C Insight verifies the declaration and enclosing function before looking up references. Microsoft mode defaults to a References-based enclosing-function approximation; native incoming calls are optional and can crash affected cpptools builds.

#### 3.4.2 Macro-use queries

When the selected macro can be associated with a same-named readable source `#define`, Callers defaults to macro-use semantics. The root keeps the exact macro name, its first level comes from References to that macro, and the macro definition plus calls written through another alias or directly through the expanded function are excluded. The same result is available on the macro name in its `#define`, at a normal use, or in another macro's replacement text, including numeric/expression macros without a Call Hierarchy root. For example, querying `LOG` in `#define LOG_ALIAS LOG` returns the direct replacement-text reference, not indirect uses spelled `LOG_ALIAS` and not every call to LOG's expanded function.

Uses with available callable symbols retain their enclosing function name, every exact occurrence, and upward expansion. Other uses remain navigable under a generic macro-reference label: the use may be outside a function, its source file may not be open, or the Provider may be unable to resolve its enclosing callable. clangd macro-use queries do not bulk-open reference files just for caller labels; opening the relevant source and refreshing can resolve that function when the Provider supplies it. A failed per-file symbol lookup preserves the exact references rather than failing the entire macro query; cancellation still cancels. The cursor's existing Definition request is reused for macro evidence instead of repeated for every non-callable symbol. Results remain subject to the active configuration, indexing, and Provider's References coverage; an inactive preprocessing branch or an unused macro may legitimately yield no uses.

Clangd mode also recognizes compiler `-D` macros when Hover explicitly identifies that exact macro. Callers keeps the macro name and lists its own References, including `#if` uses. Without a readable source definition the root is anchored at the selected use, which remains in the child results. Automatic following works with Context hidden or collapsed; macro identity and Context share at most one lazy Hover. Compiler-macro definition locations and workspace-symbol indexing may be missing or inaccurate; see the [synthetic scenario and verification steps](../validation/command-line-macros.zh-CN.md).

A contextual **Show Expanded Function Callers** title action and macro-root context-menu entry deliberately replace only the Callers tree with a callable expanded target. A retained Provider item is reused; otherwise C Insight lazily checks at most 16 actual macro uses and synchronizes those candidate documents only when the action is invoked. A macro without a resolved callable target keeps its existing result and shows an explanation. Run Show Incoming Calls on the macro name to restore macro uses. Callees and Relationship Graph remain on their existing Provider semantics, and synthetic macro-only roots never enter Callees.

#### 3.4.3 Member access classification

Field and property Callers display the Provider's complete original result without instance classification by default. After clangd prepares Call Hierarchy, C Insight requests Incoming Calls directly, avoiding member-chain parsing, root-variable References and candidate-source classification.

Set `cInsight.callHierarchy.classifyMemberCallers` to `true` to classify a simple chain such as `st->codecpar`, `st->codecpar->sample_rate`, `(st)->codecpar`, or `object.member`. Matching accesses are listed under **Selected variable**, identifiable accesses through another variable or member path follow under **Other variables or member paths**, and calls, array bases, casts, aliases, and other expressions that cannot be proven either way remain under **Variable instance could not be determined**. Every semantic access returned by the Provider remains visible. The opt-in path reads unopened candidate files directly instead of opening them as VS Code documents, reuses one root-variable References query, and limits Definition fallback to 16 candidates only when References is unavailable. It intentionally does not infer aliases or pointer assignments. The same grouping is retained in the Call Relationship Graph, restored graph sessions, and Text/JSON/Mermaid exports only while the option is enabled. Microsoft mode always retains the safe References-based member fallback when cpptools exposes no Call Hierarchy root; that complete fallback result is classified only when the option is enabled.

<a id="view-callees"></a>

### 3.5 Callees

Callees lists direct calls and explicit function references, including `cb = target`, `cb = &target`, `.fn = target` and `install(target)`. The last expression shows two sites on one line. Click to preview or double-click to open a site. The first site for each target expands. A reference does not prove that a callback runs, and C Insight does not infer a runtime target for `cb()`.

Microsoft mode shows native results first. Manually expand a node, expand to depth or run Show Outgoing Calls to check for additional function references in that function. Automatic cursor expansion, Context counts, path search and graphs use native outgoing results. The visible tree checks up to 16 candidates in documents up to 1 MiB, with at most two requests in flight and a 500 ms deadline. Only provider-confirmed functions are added. A message flags incomplete lookups.

<a id="view-supertypes"></a>

### 3.6 Supertypes

Supertypes follows the base types implemented or inherited by a C++ class or struct. Place the editor cursor on its name and run Show Supertypes, then lazily expand the desired branch. This view requires clangd; Microsoft mode does not expose the necessary public Type Hierarchy execution path.

<a id="view-subtypes"></a>

### 3.7 Subtypes

Subtypes follows derived types of the selected C++ type. Run Show Subtypes and expand only the branches you need. Supertypes and Subtypes prepare the same type root, then load their directions independently. Both support loaded-node search, relation evidence, bounded expansion and Text/JSON/Mermaid export.

<a id="view-includes"></a>

### 3.8 Includes

Includes follows files directly or indirectly included by the active C/C++ source or header. Run Show Includes; expanding reads that file and resolves textual include directives using source and compilation-database search paths. Selecting a relation previews its #include line. It does not execute a preprocessor or start the reverse workspace scan.

<a id="view-included-by"></a>

### 3.9 Included By

Included By finds workspace files that include the selected file. Run Show Included By; the first reverse expansion builds a cancellable in-memory index. File changes update an existing index, but typing in an unopened or unqueried view does not start a scan. Forward and reverse views keep independent roots. Unresolved, duplicate, cycle and system-header states remain explicit.

<a id="view-history"></a>

### 3.10 Navigation History

Navigation History shows the newest entries first and marks the current preview. Back and Forward in both views follow the order in which Code Preview displayed source locations. VS Code editor navigation is independent.

- **Automatic preview** records locations shown after moving the editor cursor with the mouse or arrow keys. A declaration and a subsequent definition at a different location count as two visits if both were displayed.
- **Manual preview** records locations shown after selecting a result, switching candidates or following a definition inside Code Preview.
- **Editor only** records locations opened directly in the editor through C Insight. **Legacy entry** identifies older records with no display information. Both are skipped by the arrows. Click one to preview it as a new visit.

If a function starts on line 32 and you click a type on line 39 to follow its definition, Back returns to line 39 and highlights the type. Line 32 is not an extra stop. Scrolling, recoloring, repeated displays of the same target and simultaneous standalone and combined previews do not add steps.

Click a previous preview to select it without adding a visit. Forward remains available until you preview a new location. Double-click or press Enter to open the entry in the editor without moving the preview cursor. Filtering by source affects only the list. Clear Navigation History clears both sets of arrows. If a file or line is unavailable, C Insight warns and skips it. Click the entry to retry.

With `cInsight.session.restore` and `cInsight.session.persistNavigationHistory` enabled (the defaults), a valid workspace snapshot restores the order, return locations, cursor and source filter. Disabling `cInsight.codePreview.restoreScrollPositions` still returns to the clicked symbol without restoring scroll offsets.

<a id="view-bookmarks"></a>

### 3.11 Bookmarks

Bookmarks persist important symbol and source positions per workspace. Add the editor symbol or a result location, rename it, organize groups, search and sort, or import/export JSON. Editing marks affected bookmarks stale and starts bounded text relocation using the stored identifier. Bookmark data is saved independently of the optional browsing-session snapshot.

<a id="view-symbol-search"></a>

### 3.12 Symbol Search

Symbol Search keeps an editable input fixed at the top of the view while results scroll independently below it. Typing sends debounced workspace-symbol queries to the active analysis engine; Ctrl+F focuses the existing input. Grouping, kind filtering, refresh, clear, and workspace-session restore remain available. A single click previews a result, a double click opens it, and right click offers Open Location and Add Bookmark.

<a id="view-document-symbols"></a>

### 3.13 Document Symbols

Typing a filter keeps focus in the input and selects the first directly matching navigable symbol in the current order, skipping ancestors shown only for context. Press Enter to open it, or Down to enter the list and choose another result; editing the query selects the first match again. Matching and sorting stay unchanged, with no automatic preview or engine query. No matches means Enter opens nothing, and Enter during IME composition only confirms input.

Document Symbols shows the active document hierarchy with theme-aware icons for symbol kinds.

Document Symbols has a persistent top search input using the same surface as Project Files. It performs case-insensitive name-substring matching over all symbols already loaded for the active document, including members inside collapsed classes or structs. Results retain matching nodes and their ancestor context without querying an engine or loading other files. The × button and Escape clear the query without hiding the field; Ctrl+F/Cmd+F focuses it. Empty matches display a symbol-specific message. Search arrows, left/right keys and Collapse All affect only the matching projection, leaving ordinary expansion records intact. Single-click preview and double-click/Enter editor navigation remain unchanged.

Document Symbols and Project Files share their filter-follow rules. While unlocked, successful double-click, Enter and context-menu Open Location actions clear the query after focus leaves, including repeated opens of the same result. Single-click preview retains it. Failed opens do not clear, and delayed completions cannot overwrite newer input. Search-box, list, context-menu and sort-picker interaction suppress automatic clearing and scrolling. Outside the view, enabled following clears only a query that hides the current center symbol; matching queries remain and the target is centered where possible. Hidden views retain search state and resume the same policy when shown, without additional background semantic queries.

Its title bar contains Lock/Unlock, Sort, Refresh and Expand/Collapse All in stable slots. Lock pauses automatic clearing, scrolling and ancestor expansion: the active document inventory and center highlight still update, and explicit filtering, clearing, expansion, sorting and navigation remain available. Unlock resumes center following once focus is outside the view. The independent lock defaults off, lasts only for the current Extension Host session, and does not change `followEditorCenter` or another view's pin state.

Expanded panes allow uninterrupted wheel browsing. When a combined pane returns to its base size, or the list height otherwise shrinks, an out-of-view followed row is smoothly centered after dimensions settle, including when it was scrolled away while expanded. Repeated expand/browse/contract cycles work the same way; a still-visible row does not move. Locks, disabled following and focus inside the view pause automatic positioning. Wheel input, search, locking and explicit navigation stop an in-progress centering animation. System or VS Code reduced-motion preferences use immediate positioning instead. The correction uses cached rows in that presentation only, without clearing the filter, expanding ancestors or querying the engine.

`cInsight.documentSymbols.sortBy` defaults to `"position"`; accepted values are `"position"` (source location), `"name"` (case-insensitive natural names) and `"type"` (symbol kind, then name and location). Only siblings are sorted, preserving hierarchy, stable node IDs, expansion and filter text. Sorting uses loaded nodes without another engine request. The Sort menu saves to workspace settings when a workspace is open, otherwise to user settings.

Document Symbols highlights the deepest loaded symbol containing the active editor viewport's center line and reveals it under the focus/lock policy above. `cInsight.documentSymbols.followEditorCenter` defaults to `true`; disabling it immediately removes the marker and stops automatic reveal. Successful unlocked explicit opens still clear the query without scrolling or expanding ancestors just to clear it. The debounced viewport update uses only loaded symbol ranges, does not issue another semantic-engine request, does no work while the view is hidden, and reveals without taking editor focus or changing the user's tree selection. A flat Provider result without full symbol ranges can be highlighted only where its reported range covers the center line.

<a id="view-project-files"></a>

<a id="project-files"></a>

### 3.14 Project Files

Double-click, Enter and Open Location use ordinary editor tabs by default, so opening another file does not replace that tab. The resource-scoped boolean `cInsight.projectFiles.persistentOpen` defaults to `true`; `false` allows preview tabs subject to VS Code's own editor settings. It is read for the target file on each open, without converting existing tabs or changing global settings or other C Insight views. Images and other non-text resources follow the same policy; single-click behavior is unchanged and does not open an editor tab.

Typing a filter keeps input focus and selects the first navigable match in the current sort order. Continue typing or press Enter to open it; Down enters the list for manual selection, while a changed query selects its first match again. Empty results cannot open an old selection, and IME confirmation does not navigate. Filtering does not rescan files or load previews. Existing clear, lock and successful-open follow rules remain unchanged.

**Project Files** is a shared Webview result view next to Document Symbols. It starts collapsed and enumerates only when shown. The view can be moved to the bottom panel or another view group.

The flat inventory includes all file types across every workspace root, not only open editors or C/C++ sources. It honors folder-specific `files.exclude` and always removes `.git` metadata; `.gitignore`, `search.exclude`, and `cInsight.exclude` are not additional filters. Git-ignored build/dependency files can therefore appear unless hidden through `files.exclude`. Duplicate names show their relative directory and, in multi-root workspaces, their root name.

Files use natural ascending name order (`file2.c` before `file10.c`). The title-bar Sort action also offers relative-path and extension order, with stable path tie-breaking. Sorting changes workspace settings but does not rescan or fetch timestamps. The active editor file is highlighted and marked **Active file**; image/custom resource editors are supported, and text diff editors use the modified side. Selecting a preview does not change this marker. Highlighting is independent from automatic scrolling.

The search box stays at the top while the list scrolls. Input immediately filters all loaded files by case-insensitive name/path substring, not regular expressions or fuzzy subsequences. Its **×** button appears only for nonempty input and clears without opening anything or moving focus away. Manual input/clear resets list scrolling to the top; no matches displays a localized empty message. Ctrl+F/Cmd+F focuses the input, and Escape clears without hiding it. Manual sorting and refreshing preserve input. Automatic handling follows these rules:

| State / action | Query | Automatic scrolling |
| --- | --- | --- |
| Unlocked single-click/Space preview | Preserved | No preview-driven movement |
| Unlocked successful double-click/Enter/Open Location | Cleared | Center the opened file where possible if following is enabled |
| Focus inside the file view, search or its menus | Preserved | Deferred |
| Unlocked focus outside the file view | Cleared only if it hides the current file | Center the current file where possible if following is enabled |
| Locked | Never automatically cleared | Disabled; active-file highlighting still updates |

Automatic actions never focus the search input, steal focus or change list selection. Failed opens do not clear; delayed completions cannot overwrite a newer query. A file outside the workspace, excluded by `files.exclude`, or absent from the bounded inventory does not cause clearing just to reveal it. Hidden views and an unfocused VS Code window defer automatic actions.

Automatic reveal places the highlighted row near the center of the list viewport, including after opening a filtered result or switching editor tabs. Near either end, or with less than one screen of files, normal scroll limits apply without adding blank rows. Repeated updates for the same visible file do not pull the list back after manual scrolling; another focus-leave cycle, unlocking or an explicit open can position it again.

The independent title-bar Lock/Unlock actions use a stable pin-icon slot. They affect only Project Files automatic clearing/scrolling, not other views, the persisted follow setting, manual operations or filesystem updates. Lock defaults off and is not session-persisted. Unlock synchronizes once when focus is outside; otherwise it waits for focus to leave. Disabling `followActiveEditor` removes highlighting and automatic reveal, but successful explicit opens still clear when unlocked.

Single-click/Space previews text from line one; double-click/Enter/Open Location opens that location using the existing navigation history and delayed-follow policy. Images, binary files, and files above 10 MiB leave the text preview unchanged with an explanation on single click; opening uses VS Code's default resource editor. Explicit text previews retain existing optional semantic coloring.

Project Files uses the same resize correction as Document Symbols: wheel browsing remains uninterrupted while expanded, and an out-of-view followed file is smoothly centered after contraction settles, across repeated cycles. A still-visible file retains its scroll position. Following, locks and focus still apply; wheel input interrupts animations, and reduced-motion preferences use immediate positioning. Only the current presentation's cached rows are used; no search clearing, file rescanning or changes to other presentations occur.

Create/delete/rename events coalesce into a 500 ms relisting; ordinary text edits do not rescan. Hiding the view cancels scans and stops its watchers; showing it reconciles files again. Enumeration, sorting, filtering, and activity markers neither read file contents nor call either semantic engine. Filesystem-watcher exclusions and remote/external changes may require the explicit Refresh action. The file inventory and query are not added to workspace-session snapshots.

| Setting | Default | Values / range | Behavior |
| --- | --- | --- | --- |
| `cInsight.projectFiles.sortBy` | `"name"` | `"name"`, `"path"`, `"type"` | Ascending presentation order; no rescan |
| `cInsight.projectFiles.followActiveEditor` | `true` | boolean | Highlight the active file; reveal only while unfocused and unlocked, clearing a hiding filter if needed; disabling does not suppress clearing after an unlocked explicit open |
| `cInsight.projectFiles.maximumFiles` | `50000` | integer, 1000–200000 | Reload when visible after changing the limit; otherwise defer until shown |

When the limit is reached, a persistent status warns that both the inventory and its local search can be incomplete. No open workspace shows a folder/workspace prompt.

<a id="view-diagnostics"></a>

### 3.15 Project Diagnostics

Project Diagnostics explains missing or incomplete results: selected engine and provider status, clangd process/index state, compilation-database selection, the active translation-unit command, search paths, definitions, diagnostics and runtime counters. Copy or export a Text/JSON report, select a database, or inspect a source diagnostic. Detailed logs and reliability appear in the diagnostics section below.

#### 3.15.1 Semantic Highlighting and Colors

Expand **Project Diagnostics → Semantic Highlighting and Colors** to check three groups:

- **Code Preview** shows the preset, custom color count, invalid categories, semantic highlighting switch and timeout. Choose a preset, toggle semantic highlighting or adjust the timeout, then pick Workspace or User settings. Press Esc to cancel. **Edit Custom Colors…** opens `cInsight.codePreview.tokenColors`. The Built-in Index waits at most 250 ms even when the configured timeout is longer.
- **Editor** shows the theme, C and C++ semantic highlighting settings, sync switch, actual sync status and destination path. **Configure Editor Highlighting…** opens the native setting. **Sync Code Preview Colors to Editor…** selects or changes where C/C++ rules are written.
- **Color Backup and Restore** shows backup availability and the number of managed semantic and TextMate rules. Expand **Preserved manual edits** to see which rules no longer follow the preview. **Restore Original Editor Colors** restores unchanged managed rules. When another workspace controls User colors, confirm takeover before restoring.

If semantic highlighting is enabled but colors look wrong, check **Last preview**. It reports the last target rendered in a standalone or combined preview, including whether any semantic tokens were actually applied. **Fallback reason** can identify a timeout, an unavailable index or a range with no applicable tokens. Opening diagnostics does not request tokens. If only the editor looks different, check its highlighting settings, workspace overrides and sync status.

<a id="layouts"></a>

<a id="view-text-search"></a>

### 3.16 Search & Replace

Choose **Search & Replace** in **C Insight: Open View…**, or run **C Insight: Search Text…**. This view searches all text files without clangd or Microsoft C/C++ queries. It can also be added to a combination as `textSearch`. Native editor Ctrl+F/H remain unchanged; within this view Ctrl+F focuses the query and Ctrl+H opens replacement controls.

The compact layout keeps the query, accessible `Aa` (match case), `ab` (whole word) and `.*` (regex) toggles, scope and previous/next navigation visible. Press Enter or use the search icon; Cancel appears only during a scan. File filters and Search details start collapsed. File filters contains include/exclude patterns and ignore rules; Search details contains scanned/skipped/timed-out and checkbox counts. Non-default filters remain effective when collapsed and show a clickable summary and count. Errors, stale results and partial-result warnings always remain visible.

Scope, previous/next navigation and the file-filter toggle appear above the query, along with active-filter summaries and expanded filter fields. The replacement input appears directly below the query when expanded.

Each independent or combined presentation remembers its own filter/details expansion during the current extension session; reloading the window restores collapsed defaults. Disclosure changes do not run searches, clear inputs or invalidate replacement plans. Replace starts collapsed, with its toggle to the left of the query. Result checkboxes appear with replacement controls; closing them retains selections for the next opening. Replacement mode, queries, results and selections remain shared across presentations.

Independent and combined views display the first 200 matches by default; file headers do not consume that allowance. The summary shows matches, or displayed/total when capped. Search details shows checked matches outside the list; replacement mode additionally keeps that warning visible. This display cap does not truncate the query or narrow file checkboxes and replacement selections. When matches are available, use Open Results Window in the title bar to take a snapshot. The command palette also offers C Insight: Open Results Window.

The editor-area results window is a read-only snapshot of one query, with independent scroll, selection and file expansion. Single-click previews; double-click or Enter opens source. It has no replacement controls. A running query continues streaming into its window; completion or cancellation fixes the snapshot. Reopening the same query focuses its window, while different queries can remain open together. Source changes mark snapshots stale and navigation revalidates content before opening a target. Hiding all presentations of the current query, including its snapshot, cancels scanning; old query windows cannot keep a new query running. Closing a window releases its data references; snapshots do not restore across restarts.

Press Enter or Search to run; Shift+Enter inserts a newline. Typing, cursor movement and source edits never automatically start a scan. Scopes are current file, open text files, a chosen folder and the entire multi-root workspace. Without a workspace, use the current file. Results group by file with line/column, context and highlighted matches. Single-click previews source; double-click or Enter opens the editor without clearing the query. Previous/Next browse matches. Checkboxes select replacement targets; the virtualized list renders only the viewport and overscan, with the inline prefix in the small view and the complete query in its large window.

Match case, whole words and regex use native VS Code workspace-search conventions. Paste newlines or press Shift+Enter for multiline text; regex content determines multiline search, with no separate option that implicitly makes `.` span newlines. Disk and unsaved documents use the same matcher. Include/exclude accept comma-separated globs such as `**/*.{c,h}, **/*.cpp`; bare names match any depth and `./` anchors at the root. Searches respect `.gitignore`, `.ignore`, `.rgignore`, `files.exclude` and `search.exclude`. As in native search, explicit include globs can override ignore-file rules; exclusion globs take precedence. Native settings `search.useParentIgnoreFiles`, `search.useGlobalIgnoreFiles`, `search.followSymlinks` and `search.smartCase` control corresponding behavior. BOM and `files.encoding` support UTF-8, UTF-16 and GBK; uncertain decoding or failed reads of matching files count as skipped.

The bundled ripgrep backend directly streams native matches. The host validates matching source snapshots, UTF-16 positions and replacement hashes without matching the file again. It runs in the current local/WSL/SSH extension host without system-tool installation. Native failures show an error instead of changing matching rules. Native `search.maxResults` defaults to 20000; `null` removes the match-count cap. Legacy candidate-file, per-file-size and total result-text search caps no longer apply. Status reports matches, scanned and skipped files. Cancellation or a reached limit retains marked partial results, which cannot be batch-replaced. Queries and results last only for the extension session.

Expand Replace, enter replacement text and optionally preserve case. Preview the current match, checked matches, one file or all results. Regex replacements support JavaScript capture syntax including `$1`, `$<name>`, `$&` and `$$`. Inspect read-only diffs, switch files with their buttons, then confirm replacement in the modal dialog. Changing checkboxes requires a fresh preview. Batches are limited to 200 files and 64 MiB of diff snapshots. Edits use VS Code WorkspaceEdit, remain unsaved and support native undo.

Incomplete, cancelled, truncated, skipped-file or stale searches cannot be batch-replaced. Query, replacement or selection changes invalidate the diff plan; all target contents and document versions are checked again before applying. Conflicts prevent edits. Read-only targets and untrusted workspaces reject replacement. Source edits only invalidate results; replacements refresh affected files, retaining original unreplaced matches rather than repeatedly discovering text inserted by replacement.

| Setting | Default | Values | Meaning |
| --- | --- | --- | --- |
| `search.maxResults` | `20000` | positive integer or `null` | Shared native/C Insight match cap; `null` means unlimited |
| `cInsight.textSearch.inlineResultLimit` | `200` | positive integer | Display cap for independent/combined views; does not limit query data, snapshot windows or replacement scope |
| `cInsight.textSearch.maximumFiles` | `50000` | deprecated | Ignored; no separate candidate-file cap |
| `cInsight.textSearch.maximumMatches` | `10000` | deprecated | Ignored; use `search.maxResults` |
| `cInsight.textSearch.maximumFileMegabytes` | `10` | deprecated | Ignored; no separate search file-size cap |

## 4. View layout and combinations

### 4.1 Native docking and grouping

View headers, containers, and layout moves remain native VS Code features; the renderer replaces only result content. Callers and Callees can still share one C Insight tab in the bottom panel. If dragging does not reach the desired drop target, run **View: Move View**, select the view, and choose the existing destination container rather than a new panel. **View: Move Focused View** is also available; no full layout reset is required.

<a id="combined-views"></a>

### 4.2 Combined views

#### 4.2.1 Create and manage combinations

Run **C Insight: Create Combined View** and select panes. Up to four native slots—**Combined View 1**, **Combined View 2**, **Combined View 3**, and **Combined View 4**—can be shown and moved independently to the bottom, left, or right. Existing independent views remain available. Each combination supports horizontal or vertical arrangement regardless of docking location.

Choose from Context, Code Preview, References, Callers, Callees, Supertypes, Subtypes, Includes, Included By, Navigation History, Bookmarks, Symbol Search, Document Symbols, Project Files, Project Diagnostics, and Search and Replace. A role can appear once per combination and in multiple combinations; Relationship Graph remains an editor panel. The combination toolbar has four buttons: add panes, change orientation, toggle hover expansion and manage. Horizontal combinations place it vertically on the left, with buttons above the name; vertical combinations place it horizontally at the top, with the name on the left and buttons on the right. The outer surface has no side gutters: toolbar and content use the available width while keeping their internal padding. This follows arrangement rather than docking location; individual pane headers and VS Code's native title bar keep their layout. Long names truncate with a full-name tooltip, and the button group scrolls when space is limited. Management supports renaming, equal sizing and deletion; each pane uses the same action order as its independent view. Its “…” menu offers actions without visible buttons (including Open View…), expansion percentage, expansion direction, moving earlier/later and removal. The pane arrow collapses it. Drag splitters or focus a splitter and use arrow keys to adjust base proportions.

#### 4.2.2 Reorder and resize panes

Drag a pane's title text to reorder it within the same combination: move left/right horizontally or up/down vertically, then release at the insertion marker. Approaching the scroll area's edge scrolls that axis. Each pane retains its base weight and collapsed state; collapsed panes can also move. Sizes freeze and hover expansion pauses during dragging; afterward base proportions return, and subsequent mouse movement can trigger hover again. Escape, window blur, pointer cancellation, dropping outside, or an external order/weight/orientation change cancels the drag. Header buttons and splitters keep their original actions; Move Earlier/Later remains available for keyboard use. Reordering uses the existing user layout settings, with no new setting or cross-combination dragging.

#### 4.2.3 Hover expansion and direction

Without a per-pane target percentage, a hovered pane targets the size calculated from twice its base weight, bounded by available space and pane minimums. Each pane's “…” menu offers **Expansion Direction…** with Both Directions (`both`), Expand Right/Down (`forward`), Expand Left/Up (`backward`) and Default Expansion Direction. Labels follow orientation, and the default option shows its current effective direction. There is no combination-wide direction button or menu.

Unconfigured panes follow current expanded order: the rightmost/bottommost expanded pane defaults to `both`, all others to `forward`. Reordering, collapsing, adding or removing panes recalculates defaults. Explicit choices stay with pane identity and do not affect matching panes in another combination.

Forward borrows trailing slack while fixing the leading edge; backward borrows leading slack while fixing the trailing edge; both allows redistribution on both sides. One-way consecutive hovers preserve visible sizes outside the permitted side. Insufficient slack limits growth without borrowing from the wrong side or adding overflow. Leaving the entire combination restores base proportions.

Legacy combination-wide `hoverDirection` values are read as explicit choices for existing panes, preserving their behavior. Reading never writes settings; the next user layout edit saves the new `hoverDirections` format. An existing per-pane mapping takes priority. Restoring one pane's default removes only its explicit choice; other legacy choices remain, and newly added panes follow positional defaults.

<a id="combined-hover-size"></a>

#### 4.2.4 Per-pane expansion targets

Choose **Set Hover Expansion Size…** from a child pane's **…** menu and enter an integer from `1` to `100`. A value of `65` targets 65% of the combination's usable width, or height for vertical layouts, excluding the global toolbar, splitters and collapsed panes. The menu shows the current target or **Default expansion**, and offers **Restore Default Hover Expansion Size** when an override exists. Cancelled, invalid or unchanged input does not save.

Targets belong to one pane in one combination. They follow the pane when reordered and are removed with it; another combination's matching pane is unaffected. Ordinary splitters and equal-size reset still adjust only base ratios. Restoring default removes the percentage override and returns to weighted expansion without resetting the base layout. The optional layout field `hoverSizePercentages` maps included role suffixes to integer percentages; omitted, invalid or absent-role entries use the default behavior.

Targets cannot shrink a pane below its base size or compress neighbors below 160 px horizontally or 80 px vertically. Forward mode borrows only trailing slack and retains preceding expanded panes, so a target may not be reached and the last pane still cannot grow backwards. Both-direction mode can use space on either side but retains the same minima. Changes need no reload; protected controls retain their geometry until fresh content movement applies the new target. Pane state and semantic queries are unchanged.

#### 4.2.5 Control protection and timing

Entering the global toolbar, a pane header, the entire Code Preview header including both edges or a search/result toolbar cancels pending resizing and freezes an active animation at its visible pixels. Fresh pointer movement in content restarts the dwell. Mode changes made over controls are saved immediately but geometry changes wait until pointer departure. This protection also applies to both-direction mode.

`cInsight.combinedViews.hoverEnterDelay` controls dwell (default `200` ms), `cInsight.combinedViews.hoverAnimationDuration` controls expansion/restoration animation (default `200` ms), and `cInsight.combinedViews.hoverLeaveDelay` controls the wait after leaving the entire combination (default `250` ms). All three are user-wide integer settings from `0` to `10000` ms and update all combinations without reloading. Zero means immediate expansion, no animation, or immediate restoration respectively; changing an active wait restarts it with the new value. Expanded panes have a minimum width of 160 px horizontally or height of 80 px vertically; undersized combinations scroll internally. A single expanded pane does not enlarge. Dragging, text selection, held mouse buttons and menus pause automatic resizing, and reduced-motion preferences always disable animation. Hovering does not focus, query the engine, reload code, or resize VS Code's outer view boundaries.

#### 4.2.6 Shared feature state

Results, business filters and feature pins/locks remain shared. Callers/Callees retain their shared pin; References has its own pin; Code Preview shares its target and lock. Each tree presentation keeps independent local filtering, expansion, selection and scrolling. Symbol/file lists share their feature lock but manage local filter clearing and following independently. Actions target the originating presentation; editor commands prefer the last-used visible matching presentation, then the original view. Query demand is the OR of all visible presentations; hiding a combination or collapsing/removing its pane withdraws that presentation's demand without creating a second engine or semantic controller.

#### 4.2.7 Themes and fonts

Combined panes follow VS Code's dark, light and high-contrast themes for horizontal/vertical scrollbars, interface typography, inputs and focus indicators. Source text uses `editor.fontFamily` and `editor.fontSize`; fixed preview colors still follow `cInsight.codePreview.colorScheme` and `tokenColors`. Theme and font updates apply to styles while retaining filters, expansion and scroll positions.

#### 4.2.8 Saved layout settings

`cInsight.combinedViews.slot1` through `slot4` are application/user settings shared across projects. Each defaults to `{"enabled":false,"title":"","direction":"horizontal","views":[],"ratios":[]}`. `enabled` shows the slot, `title` allows up to 80 characters (empty uses the default), `direction` accepts `horizontal` or `vertical`, and optional `hoverDirections` maps pane roles to `forward`, `backward` or `both`, with omitted entries following expanded order. The old `hoverDirection` is accepted only for compatibility as described above. `views` lists unique role suffixes, and `ratios` supplies matching positive weights from `0.001` to `1000` (missing entries use `1`). Role suffixes are `context`, `preview`, `references`, `callers`, `callees`, `supertypes`, `subtypes`, `includes`, `includedBy`, `history`, `bookmarks`, `workspaceSymbols`, `symbols`, `projectFiles`, `status`. Native docking positions remain VS Code-managed; layout settings contain no source paths or semantic results. `cInsight.combinedViews.hoverExpand` defaults to `true` and is independent of feature locks.

```json
{
  "cInsight.combinedViews.slot1": {
    "enabled": true,
    "title": "Code browsing",
    "direction": "horizontal",
    "hoverDirections": {"preview": "forward", "references": "backward"},
    "hoverSizePercentages": {"preview": 65},
    "views": ["preview", "callers", "references"],
    "ratios": [2, 1, 1]
  },
  "cInsight.combinedViews.hoverExpand": true,
  "cInsight.combinedViews.hoverEnterDelay": 200,
  "cInsight.combinedViews.hoverAnimationDuration": 200,
  "cInsight.combinedViews.hoverLeaveDelay": 250
}
```

### 4.3 How combinations complement native views

VS Code already lets you move, group and resize native views. A combined view adds a C Insight-specific browsing surface inside one native view; it does not replace the outer workbench layout. See [VS Code's layout guide](https://code.visualstudio.com/docs/configure/custom-layout#_drag-and-drop-views-and-panels).

| Reading need | Native VS Code layout | C Insight combined view |
| --- | --- | --- |
| Move a browsing setup | Move views or containers and group them | Move one combination; manage its internal order and proportions together |
| Temporarily gain reading space | Resize boundaries or collapse neighboring views | Hover expands a content pane and leaving restores proportions; controls pause resizing |
| Reuse a feature in several setups | Use the original view placement | Up to four named combinations reuse shared results, with local tree filtering, expansion and scrolling |
| Reuse internal layout across projects | VS Code owns native view/container placement | User settings retain combination names, roles, directions and proportions |
| Available content | Native and extension-contributed views | The sixteen C Insight roles; original independent views remain available and graphs stay in editor tabs |

<a id="shared-interactions"></a>

## 5. Shared navigation and browsing tools

### 5.1 Source-result mouse and keyboard actions

Result trees use a shared Webview renderer. Clicking a source-location name previews it; double-clicking opens it in the editor without changing branch expansion. Only disclosure arrows or the left/right keys expand and collapse branches. The same rules apply to Callers, Callees, Context, References, Type/Include Hierarchy, Navigation History, Bookmarks, Document Symbols, and Project Diagnostics. Enter opens the selected result; Space previews it. Press Ctrl+F/Cmd+F to filter loaded rows, including folded branches and the paths to matching descendants. This works in both call layouts without loading new branches. Use × to clear or Esc to clear and close. Document Symbols, Project Files, Symbol Search and Search & Replace keep their inputs visible; the shortcut focuses the input. References and Bookmarks share text filters across presentations. The renderer virtualizes rows and resolves source descriptions only for the displayed viewport.

C Insight treats the second click on the same result name within `cInsight.navigation.doubleClickInterval` (default 500 ms) as a double click. The first click previews immediately; the second opens the editor and never changes expansion. Enter opens immediately, while Space previews. Symbol Search retains its existing activation classifier. Opening a result with double click or Enter does not immediately replace cursor-driven Context, Code Preview, References, Callers, or Callees results. Following resumes after the editor cursor moves to a different position with the mouse or keyboard; Document Symbols and Project Diagnostics still follow the active file immediately. Explicit Open Location, Go to Definition, Code Preview editor navigation, and Relationship Graph navigation retain their existing behavior. Clicking a navigable symbol inside Code Preview follows its definition there; double-clicking source text or blank space opens the corresponding or nearest rendered line in the editor. Pin and lock controls continue to block automatic replacement while allowing explicit navigation.

After opening source from a result tree, Code Preview, Go to Definition or Relationship Graph, use native VS Code Back/Forward commands or mouse side buttons bound to them to return between the origin and destination. Code Preview's own browsing history remains separate.

### 5.2 Call Hierarchy operations

Callers and Callees start as vertical lists. Use **Toggle Callers Layout** or **Toggle Callees Layout** in the view title bar or Command Palette to switch to a horizontal tree. Each direction remembers its own layout across sessions and shares that preference with its Combined View panes. Switching preserves selection and expanded branches without querying the engine again.

The root sits on the left. Each new level branches to the right. A node's line number marks its navigation target; hover for the file path and details. Click to preview, double-click or press Enter to open, and use the `+`/`−` controls or arrow keys to expand and collapse. Drag empty space to pan, scroll vertically with the wheel, or hold Shift to scroll horizontally. Filtering keeps the ancestors of matching nodes visible.

Callers and Callees automatically expand the root's first level by default. Only a visible direction is automatically queried; explicit Show Incoming Calls and Show Outgoing Calls commands remain direction-specific. Set `cInsight.callHierarchy.defaultDepth` to `0` to keep new roots collapsed. Expanding a node displays every returned call site directly as a source-ordered row: two calls from `add` appear as two `add` rows and three calls from `main` appear as three `main` rows. Callers first prepend every independent declaration of the function being expanded. Those declarations are loaded and cached only when that semantic node is expanded; they are searchable and navigable but do not participate in call depth, paths, budgets, sessions, or semantic exports. Only the earliest call occurrence of each semantic caller or callee can lazily load the next level.

Callers and Callees share one pin state. A pin blocks automatic target replacement, while explicit queries, expansion, loaded-node search, bounded caller/callee path search and exports remain available. Exports read loaded semantic relationships; declarations do not consume call budgets or become call edges.

### 5.3 Relationship graphs

Run Show Relationship Graph for a function/type, or Show File Relationship Graph for the active file. The graph opens in an editor tab. Expand calls, inheritance, includes and explicit defining/containing relations; select nodes to preview source, double-click to open, search loaded nodes, collapse branches, pan/zoom and export Text/JSON/Mermaid. Call/type/include trees share query caches with the graph, but keep independent presentation state.

### 5.4 Pins, locks and workspace sessions

Context pin pauses the automatic follow chain. References has an independent pin; Callers/Callees share theirs. Code Preview lock blocks cursor following but allows explicit browsing. Document Symbols and Project Files independently lock automatic clear/reveal. Workspace snapshots can restore supported history, preview, reference/search state, precise call branches and still-open graphs; type/include trees are not restored.

<a id="update-model"></a>

## 6. Update logic and resource use

### 6.1 Automatic following and empty positions

Queries are demand-driven: hidden relationship views do not issue their corresponding automatic detail requests.

When an automatic cursor query returns no definition, declaration, Call Hierarchy root, hover, or symbol information, C Insight treats the position as symbol-free and preserves the existing Context, Code Preview, References, Callers, and Callees. It also skips delayed References and call-count details for that position. Explicit Refresh, Find All References, and Show Incoming/Outgoing Calls still query and publish the selected position, including an empty result; switching to a non-C/C++ editor retains the existing clear behavior.

Typing does not issue a cursor-driven semantic refresh, regardless of typing cadence or the number of caret/selection events VS Code emits for one edit. The edit gate remains active until deliberate mouse or keyboard movement leaves the edit, while a short event-association window absorbs positions that differ slightly from the reported insertion endpoint. Movement within the same identifier is deduplicated, whitespace preserves the current results without querying, and a location already confirmed symbol-free is remembered until that document changes. Non-whitespace punctuation remains queryable so C++ operators are not hidden. Explicit commands always bypass this automatic gate.

### 6.2 Cache invalidation and explicit requests

An empty Microsoft field-reference result is not retained in the hierarchy cache because cpptools can return one transiently while its browse database becomes ready. Running Show Incoming Calls or Refresh explicitly also invalidates the current hierarchy cache before issuing a fresh Provider query.

Source edits mark loaded Call and Type Hierarchy results stale but defer cache clearing until the next actual hierarchy request. This preserves the visible trees during typing and avoids repeated cache work when no hierarchy view is queried. Repeated edits publish each identical stale state only once.

### 6.3 Secondary updates during editing

Continuous edits are coalesced before secondary UI work. Visible Document Symbols waits 800 ms after the last edit; Code Preview skips rerendering when a change is entirely below its rendered range and otherwise rerenders once after 200 ms; Include Hierarchy compares a 500 ms debounced `#include` fingerprint and ignores ordinary body edits. An unopened or unqueried Included By view never starts a reverse workspace scan because of typing. Relationship Graph publishes the same source-stale state only once, and diagnostic bursts are merged into a 500 ms Project Diagnostics refresh.

<a id="configuration"></a>

## 7. Configuration and commands

### 7.1 Setting families

Open **Settings** and search for `C Insight` to see every setting, accepted value, range, and default in the active display language. Stable configuration IDs begin with `cInsight.`. Important groups include:

The `cInsight.documentSymbols.*` family controls Document Symbols presentation and viewport following.

- `cInsight.engine`, `cInsight.clangd.*`, `cInsight.microsoft.*`, `cInsight.builtin.*`, `cInsight.compileCommandsDir`, `cInsight.fallbackFlags`, and `cInsight.exclude`
- `cInsight.codePreview.*`, `cInsight.analysis.*`, `cInsight.backgroundIndex.*`, `cInsight.diagnostics.*`, `cInsight.followCursor`, `cInsight.followCursorDelay`, `cInsight.followCursorDetailsDelay`, and `cInsight.navigation.*`
- `cInsight.references.*`, `cInsight.callHierarchy.*`, and `cInsight.export.*`
- `cInsight.typeHierarchy.*`, `cInsight.includeHierarchy.*`, and `cInsight.relationshipGraph.*`
- `cInsight.history.*`, `cInsight.bookmarks.*`, `cInsight.symbolSearch.*`, and `cInsight.session.*`
- `cInsight.combinedViews.*` for user-wide combined layouts and hover expansion
- `cInsight.includeDeclarationInReferences` and `cInsight.includeSystemReferences`

The [Chinese configuration tables](user-guide.zh-CN.md#configuration) enumerate every key, default, range and meaning.

`cInsight.clangd.macroEncodingFallback` is a resource-scoped boolean, default `false`. It recovers references and macro callers when a saved GB2312/GBK/GB18030 macro definition has different disk and editor UTF-8 byte offsets. When a macro-definition query detects this risk with fallback disabled, a bottom-right notification explains the performance cost and offers **Enable Fallback…**, **Open Settings**, or **Do Not Remind for This Workspace**. It appears at most once per workspace/window session; opting out persists across reloads. An unaffected GB-encoded macro does not trigger it.

Choose a workspace or user default. In a multi-root workspace, the containing folder is offered first. In WSL/SSH choose the remote project folder or workspace to keep the change local to that project. Files outside a workspace offer the Settings action. The setting applies on the next query without restarting clangd; manually refresh existing results. Changing it does not query pinned or hidden views.

```json
{
  "cInsight.engine": "clangd",
  "cInsight.clangd.macroEncodingFallback": true
}
```

Compatibility queries verify the exact disk macro identity and merge references, not same-name text matches or all callers of an expanded function. First queries and cache misses may take longer. Each operation has a 10-second deadline; caching holds at most 32 macros and 20,000 locations in total, without truncating results beyond that budget. Inspection is limited to open, saved files up to 8 MiB. Unsaved definitions, unverified identities and timeouts retain the original results, with a centralized reliability explanation. Saving files, explicit Refresh, relevant configuration changes and clangd restarts invalidate the cache. Microsoft and the Built-in Index are unaffected.

### 7.2 Editor menu and shortcuts

Find general commands under **C Insight** in the Command Palette. Context menus and view title bars expose commands relevant to the current editor, view, or selected node.

The C/C++ editor context menu places C Insight's entries immediately after clangd's **Switch Between Source/Header**, when that command is present, with a native separator between the two groups. They start with **Open View…**, followed by Bookmark Current Symbol, Show Includes, Show Included By, Show Relationship Graph, Show File Relationship Graph, and **C Insight: Symbol Navigation**. That submenu contains Go to Definition, Find All References, Show Incoming Calls, Show Outgoing Calls, Show Supertypes, and Show Subtypes. Call commands appear for C/C++; type commands appear for C++/Objective-C++. The Command Palette, F12/Shift+F12, pane toolbars, result-item menus and native VS Code commands retain their existing entry points.

### 7.3 View-title actions

In Context, Code Preview, References, Callers and Callees, title-bar Refresh queries the active C/C++ editor cursor for that view alone. For example, pin A, move to B and refresh Callers: Callers shows B, Callees stays on A, and both stay pinned. A position without a symbol preserves the existing results. Document Symbols rereads the active file. The Command Palette's **C Insight: Refresh** follows the editor cursor across views.

Pins indicate locking without adding a row. Call trees place Pin, Refresh, Expand to Depth, Collapse/Expand All, Find Path and Layout in order. The optional expanded macro action comes last. Stop replaces the layers icon for Expand to Depth while running. Hierarchy exports and bookmark transfers are under **…**. History offers Back, Forward and a source filter, with Clear under **…**.

Document Symbols, References, Bookmarks, Project Diagnostics, Callers, Callees, Supertypes, Subtypes, Includes and Included By show Collapse All when any branch is open. Once folded, Expand All restores only already loaded branches. The button disappears if there are no branches to act on. Use a single arrow or Expand to Depth to request new levels.

Project Diagnostics provides Refresh, Copy Report, Export JSON and Expand/Collapse All. Open the engine, index or database group for maintenance actions. Actions appear as slightly raised buttons, or outlined buttons in high-contrast themes. Click a button or press Enter or Space to run it. Moving the selection with arrow keys does not execute a repair.

### 7.4 Cross-compilation

Cross-compiled bare-metal and embedded Linux projects should generate that database from the real target toolchain. Configure a narrow clangd `--query-driver` allowlist when the driver must supply target and system-header defaults; keep `--sysroot`, `--target`, CPU/ABI options, includes, and defines in compile commands or `.clangd`, not in clangd server arguments. Microsoft mode requires its own cpptools `compileCommands` and `compilerPath` configuration. See [Cross-compilation and embedded projects](cross-compilation.en.md) for complete examples and Remote-path constraints.

<a id="diagnostics-and-privacy"></a>

## 8. Diagnostics, privacy and limits

### 8.1 Reliability and diagnostics

Starting and restarting use the default background unless a problem needs attention. Visible `Indexing` progress uses a yellow background while building, rebuilding or updating the index. Progress does not count as an issue. Click the checkmark or a progress-only item to open Project Diagnostics.

A clock with **Pending load** or **Pending update** means the Built-in Index cannot serve queries yet. Wait for the next query or click the status bar and choose **Check Built-in Index**. Opening the menu alone doesn’t start a scan. If a previously approved project has no reusable snapshot, confirm the rebuild before scanning.

If memory protection interrupts snapshot loading, the saved snapshot stays intact. Cursor movement won’t retry the load. Once memory is available, choose **Check Built-in Index** in the status bar menu to retry.

Status text, tooltips and diagnostic actions follow the VS Code display language. The progress label stays `Indexing`. For a change to the active compilation database, see §8.2. Microsoft C/C++ reloads its own configuration; choose **Reload Window** if results remain stale. The Built-in Index does not use this database.

If there is a warning or error, even during indexing, click the status item to see actions grouped by problem, with engine failures first. Press `Esc` to leave the sidebar and settings unchanged. **Common Actions** always offers **Switch Analysis Engine…** (or **Select Analysis Engine…**), **Open Project Diagnostics** and **Getting Started**.

- **clangd:** A missing executable keeps the startup error notification and a red status. Set the executable path, restore automatic detection or retry. A missing or invalid compilation database, an unmatched source file, missing headers and macro encoding mismatches each have their own actions.
- **Built-in Index:** Build the first index, retry an update, rebuild, inspect cache details or restart a stopped query worker as appropriate.
- **Microsoft C/C++:** Open the extension page, check IntelliSense or resolve a provider conflict.

Project Diagnostics explains engine availability, compilation database detection, the active file command, indexing progress, request performance, and result reliability. Runtime counters include edit-induced cursor suppression, same lexical-target deduplication, known symbol-free target suppression, and rejected stale context writes to Code Preview. Raw clangd/cpptools logs, command IDs, setting IDs, symbol names, file paths, and exported JSON field names remain untranslated so diagnostic evidence and automation stay stable.

Set `cInsight.logLevel` to `debug`, `info` (default), `warn`, `error` or `off` to control new messages in **Output → C Insight** immediately. Each level includes higher severities. It does not restart an engine or affect notifications, diagnostics or **C Insight: clangd** (`cInsight.clangd.logLevel`). Reading, scrolling or selecting log lines in the Output panel does not trigger a source refresh. Check relative paths before sharing logs.

Use `[Query]` operation numbers to separate queue time (`waitMs`) from execution (`durationMs`). Check `[Refresh]`, `[Navigation]` and `[Preview]` for hidden, pinned or superseded work. `[Index]` distinguishes full checks, incremental updates and rebuilds; `[Encoding]` summarizes decoding and skips. Search and replacement summaries omit input text.

For a compilation database prompt, enable `debug`, wait for `[CompilationDB] baseline=ready` (the log includes an operation number), then edit and save. Collect the editor events, decision, choice and asynchronous comparison for the same batch. `contentChanged` compares bytes, `entriesChanged` compares parsed entries including order, and `unknown` means there was no reliable comparison. The debug comparison uses consecutive samples. Restart decisions compare the path and compile commands with the last clangd launch. File events cannot identify the writer. Return to `info` when done.

If the managed clangd process exits unexpectedly, C Insight automatically restarts it up to four times in a three-minute sliding window. A fifth close stops the crash loop; inspect **C Insight: clangd**, then run **C Insight: Restart clangd** explicitly. A `Server process exited with signal SIGSEGV` line is the primary process failure. Subsequent `EPIPE`, destroyed-stream, and `textDocument/didOpen failed` messages are secondary effects of pending synchronization reaching the closed pipe; C Insight collapses duplicates but cannot repair the clangd defect that caused the signal. Automatic recovery resets index progress and marks dependent semantic results stale until the new process is ready.

### 8.2 Compilation-database paths

Choose **Set clangd Executable Path…** or **Set compile_commands.json Path…** from the status menu. Paste a path or use the folder button, then press Enter. For the database you can also enter its directory. Relative paths use the first workspace folder. In WSL or SSH use paths on the remote host. Select only a trusted executable: C Insight runs it with `--version` in a trusted workspace. Database validation checks the name, JSON and command entries. After validation, review the impact and select where to save `cInsight.clangd.path` or `cInsight.compileCommandsDir` in the Quick Pick. Prefer workspace scope for project-specific paths. Single folders use `.vscode/settings.json`, saved workspaces use the `.code-workspace` file, and VS Code manages user defaults for the current profile. In clangd mode, C Insight restarts the engine and refreshes diagnostics. Confirm the same path again to retry after repairing a file in place.

In clangd mode, a relative `cInsight.compileCommandsDir` is resolved against the first workspace folder. The setting does not interpolate `${workspaceFolder}`; use `"build"` or an absolute directory. C Insight passes the selected directory to clangd but never executes build commands or compilation-database entries. An explicit `--query-driver` does authorize clangd to execute a matching trusted driver. In Microsoft mode, the same C Insight setting supports diagnostics but does not configure cpptools.

C Insight coalesces workspace `compile_commands.json` events for 750 ms. Inactive files, timestamps, identical rewrites, JSON formatting and key order do not trigger clangd restarts. For a new active database or changed compile commands, choose **Restart clangd** for this change, **Later** to continue browsing or **Allow Automatic Restart…** to set `cInsight.clangd.autoRestartOnCompilationDatabaseChange` (default `false`) for this workspace or as a user default. Approval restarts clangd once immediately if the setting takes effect here. Esc cancels the change.

Subsequent automatic restarts require a stable database for 5 seconds, no C/C++ text edits for `cInsight.clangd.autoRestartIdleSeconds` (default 15, integer 5–300) and at least 60 seconds since the last automatic restart. These waits overlap. Navigation, scrolling and saves without edits do not reset the idle timer. Click the yellow status bar item to **Restart clangd Now**, **Defer This Automatic Restart** until a different command change or **Disable Automatic Restart…**. Reverting to the launch commands cancels the pending restart.

Deletion or an unknown baseline requires manual confirmation. Incomplete files are checked again before any decision. After failure, restart manually to resume automatic restarts. Reloading commands does not guarantee immediate reindexing of unopened files when switching targets.

### 8.3 Privacy

C Insight has no telemetry and does not upload source code. See [Privacy](../../PRIVACY.md), [Security](../../SECURITY.md), and [Contributing](../../CONTRIBUTING.md) for the complete boundaries and maintenance workflow. For detailed feature behavior, use the [Simplified Chinese manual](user-guide.zh-CN.md).

### 8.4 Analysis boundaries

Static analysis cannot resolve every runtime dispatch target, function pointer, alias, generated macro expansion, template instantiation or inactive preprocessing branch. Evidence and confidence distinguish semantic results from conservative inference. Include relationships are textual, not a full preprocessing evaluation.

<!-- GENERATED COMMAND REFERENCE START -->

<a id="command-reference"></a>

## 9. Complete command reference

This section is generated from `package.json`. The table lists Command Palette, view-title, editor-context, tree-item, and default-keybinding entry points. Palette and menu visibility follows the running engine and view state; hidden compatibility commands remain callable by existing keybindings.

| Command | Command ID | Entry points |
| --- | --- | --- |
| Getting Started | `cInsight.gettingStarted` | Command Palette |
| Open User Guide | `cInsight.openUserGuide` | Command Palette |
| Select Analysis Engine… | `cInsight.selectEngine` | Command Palette |
| Check Project Setup | `cInsight.setup` | Command Palette |
| Open View… | `cInsight.openView` | Command Palette; Editor context menu; View title |
| Create Combined View | `cInsight.combinedViews.create` | Command Palette |
| Manage Combined View | `cInsight.combinedViews.manage` | Command Palette |
| About | `cInsight.about` | Command Palette |
| Show Relationship Graph | `cInsight.relationshipGraph.show` | Command Palette; Editor context menu |
| Show File Relationship Graph | `cInsight.relationshipGraph.showFile` | Command Palette; Editor context menu |
| Export Relationship Graph as Text | `cInsight.relationshipGraph.exportText` | Command Palette |
| Export Relationship Graph as JSON | `cInsight.relationshipGraph.exportJson` | Command Palette |
| Export Relationship Graph as Mermaid | `cInsight.relationshipGraph.exportMermaid` | Command Palette |
| Go to Definition | `cInsight.goToDefinition` | Command Palette; Editor context menu → C Insight: Symbol Navigation; Keybinding `f12` |
| Find All References | `cInsight.findReferences` | Command Palette; Editor context menu → C Insight: Symbol Navigation; Keybinding `shift+f12` |
| Show Incoming Calls | `cInsight.showIncomingCalls` | Command Palette; Editor context menu → C Insight: Symbol Navigation |
| Show Expanded Function Callers | `cInsight.callers.showExpandedTarget` | Command Palette; Callers title; Tree item context menu |
| Show Outgoing Calls | `cInsight.showOutgoingCalls` | Command Palette; Editor context menu → C Insight: Symbol Navigation |
| Pin Context | `cInsight.pinContext` | Command Palette; Context title |
| Unpin Context | `cInsight.unpinContext` | Command Palette; Context title |
| Pin References | `cInsight.pinReferences` | Command Palette; References title |
| Unpin References | `cInsight.unpinReferences` | Command Palette; References title |
| Pin Callers and Callees | `cInsight.pinCallHierarchy` | Command Palette; Callers title; Callees title |
| Unpin Callers and Callees | `cInsight.unpinCallHierarchy` | Command Palette; Callers title; Callees title |
| Refresh | `cInsight.refresh` | Command Palette |
| Restart clangd | `cInsight.restartClangd` | Command Palette |
| Restore Provider Settings | `cInsight.restoreProviderSettings` | Command Palette |
| Sync Code Preview Colors to Editor | `cInsight.syncPreviewColors` | Command Palette |
| Restore Original Editor Colors | `cInsight.restoreEditorColors` | Command Palette |
| Refresh Project Diagnostics | `cInsight.diagnostics.refresh` | Command Palette; Project Diagnostics title |
| Open Project Diagnostics | `cInsight.openProjectDiagnostics` | Command Palette |
| Show clangd Log | `cInsight.diagnostics.showClangdLog` | Command Palette |
| Copy Project Diagnostics Report | `cInsight.diagnostics.copyReport` | Command Palette; Project Diagnostics title |
| Export Project Diagnostics as Text | `cInsight.diagnostics.exportText` | Command Palette |
| Export Project Diagnostics as JSON | `cInsight.diagnostics.exportJson` | Command Palette; Project Diagnostics title |
| Restart Background Indexing | `cInsight.index.refresh` | Compatibility command (hidden) |
| Update Built-in Index | `cInsight.builtin.updateIndex` | Command Palette |
| Force Rebuild Built-in Index… | `cInsight.builtin.rebuildIndex` | Command Palette |
| Select Compilation Database | `cInsight.diagnostics.selectCompilationDatabase` | Command Palette |
| Use Automatic Compilation Database Detection | `cInsight.diagnostics.clearCompilationDatabase` | Command Palette |
| Open Location | `cInsight.openLocation` | Command Palette; Tree item context menu |
| Search Workspace Symbols | `cInsight.searchSymbols` | Command Palette |
| Refresh Workspace Symbol Search | `cInsight.symbolSearch.refresh` | Command Palette; Symbol Search title |
| Clear Workspace Symbol Search | `cInsight.symbolSearch.clear` | Command Palette |
| Group Workspace Symbols | `cInsight.symbolSearch.groupBy` | Command Palette; Symbol Search title |
| Filter Workspace Symbol Types | `cInsight.symbolSearch.filterKinds` | Command Palette; Symbol Search title |
| Filter Navigation History | `cInsight.history.filter` | Command Palette; Navigation History title |
| Clear Navigation History | `cInsight.history.clear` | Command Palette; Navigation History title |
| Bookmark Current Symbol | `cInsight.bookmarks.addCurrent` | Command Palette; Editor context menu; Bookmarks title |
| Add Bookmark | `cInsight.bookmarks.add` | Command Palette; Tree item context menu |
| Rename Bookmark | `cInsight.bookmarks.rename` | Command Palette; Tree item context menu |
| Change Bookmark Group | `cInsight.bookmarks.changeGroup` | Command Palette; Tree item context menu |
| Delete Bookmark | `cInsight.bookmarks.delete` | Command Palette; Tree item context menu |
| Refresh Bookmarks | `cInsight.bookmarks.refresh` | Command Palette; Bookmarks title |
| Filter Bookmarks | `cInsight.bookmarks.search` | Compatibility command (hidden) |
| Clear Bookmark Filter | `cInsight.bookmarks.clearSearch` | Compatibility command (hidden) |
| Sort Bookmarks | `cInsight.bookmarks.sort` | Command Palette; Bookmarks title |
| Import Bookmarks | `cInsight.bookmarks.import` | Command Palette; Bookmarks title |
| Export Bookmarks | `cInsight.bookmarks.export` | Command Palette; Bookmarks title; Tree item context menu |
| Rename or Merge Bookmark Group | `cInsight.bookmarks.renameGroup` | Command Palette; Tree item context menu |
| Delete Bookmark Group | `cInsight.bookmarks.deleteGroup` | Command Palette; Tree item context menu |
| Restore Previous Workspace Session | `cInsight.session.restore` | Command Palette |
| Clear Saved Workspace Session | `cInsight.session.clear` | Command Palette |
| Filter References | `cInsight.references.search` | Compatibility command (hidden) |
| Clear Reference Filter | `cInsight.references.clearSearch` | Compatibility command (hidden) |
| Change Reference Grouping | `cInsight.references.groupBy` | Command Palette; References title |
| Change Reference Scope | `cInsight.references.scope` | Command Palette; References title |
| Filter References by Confidence or Evidence | `cInsight.references.filterEvidence` | Command Palette; References title |
| Load More References | `cInsight.references.loadMore` | Command Palette |
| Show All References | `cInsight.references.showAll` | Command Palette |
| Copy Reference | `cInsight.references.copy` | Command Palette; Tree item context menu |
| Copy All References | `cInsight.references.copyAll` | Command Palette |
| Export References as Text | `cInsight.references.exportText` | Command Palette |
| Export References as JSON | `cInsight.references.exportJson` | Command Palette |
| Open Reference List in Editor | `cInsight.references.openList` | Command Palette |
| Toggle Callers Layout (Vertical List / Horizontal Tree) | `cInsight.callers.toggleLayout` | Command Palette; Callers title |
| Toggle Callees Layout (Vertical List / Horizontal Tree) | `cInsight.callees.toggleLayout` | Command Palette; Callees title |
| Expand Callers to Depth | `cInsight.callers.expandToDepth` | Command Palette; Callers title |
| Expand Callees to Depth | `cInsight.callees.expandToDepth` | Command Palette; Callees title |
| Stop Call Hierarchy Expansion | `cInsight.callHierarchy.stopExpansion` | Command Palette; Callers title; Callees title |
| Search Loaded Callers | `cInsight.callers.search` | Compatibility command (hidden) |
| Search Loaded Callees | `cInsight.callees.search` | Compatibility command (hidden) |
| Export Callers as Text | `cInsight.callers.exportText` | Command Palette; Callers title |
| Export Callers as JSON | `cInsight.callers.exportJson` | Command Palette; Callers title |
| Export Callees as Text | `cInsight.callees.exportText` | Command Palette; Callees title |
| Export Callees as JSON | `cInsight.callees.exportJson` | Command Palette; Callees title |
| Find Caller Path | `cInsight.callers.findPath` | Command Palette; Callers title |
| Find Callee Path | `cInsight.callees.findPath` | Command Palette; Callees title |
| Export Callers as Mermaid | `cInsight.callers.exportMermaid` | Command Palette; Callers title |
| Export Callees as Mermaid | `cInsight.callees.exportMermaid` | Command Palette; Callees title |
| Show Supertypes | `cInsight.typeHierarchy.showSupertypes` | Command Palette; Editor context menu → C Insight: Symbol Navigation; Supertypes title |
| Show Subtypes | `cInsight.typeHierarchy.showSubtypes` | Command Palette; Editor context menu → C Insight: Symbol Navigation; Subtypes title |
| Expand Supertypes to Depth | `cInsight.supertypes.expandToDepth` | Command Palette; Supertypes title |
| Expand Subtypes to Depth | `cInsight.subtypes.expandToDepth` | Command Palette; Subtypes title |
| Stop Type Hierarchy Expansion | `cInsight.typeHierarchy.stopExpansion` | Command Palette; Supertypes title; Subtypes title |
| Filter Loaded Supertypes | `cInsight.supertypes.search` | Command Palette; Supertypes title |
| Filter Loaded Subtypes | `cInsight.subtypes.search` | Command Palette; Subtypes title |
| Export Supertypes as Text | `cInsight.supertypes.exportText` | Command Palette; Supertypes title |
| Export Supertypes as JSON | `cInsight.supertypes.exportJson` | Command Palette; Supertypes title |
| Export Supertypes as Mermaid | `cInsight.supertypes.exportMermaid` | Command Palette; Supertypes title |
| Export Subtypes as Text | `cInsight.subtypes.exportText` | Command Palette; Subtypes title |
| Export Subtypes as JSON | `cInsight.subtypes.exportJson` | Command Palette; Subtypes title |
| Export Subtypes as Mermaid | `cInsight.subtypes.exportMermaid` | Command Palette; Subtypes title |
| Show Includes | `cInsight.includeHierarchy.showIncludes` | Command Palette; Editor context menu; Includes title |
| Show Included By | `cInsight.includeHierarchy.showIncludedBy` | Command Palette; Editor context menu; Included By title |
| Expand Includes to Depth | `cInsight.includes.expandToDepth` | Command Palette; Includes title |
| Expand Included By to Depth | `cInsight.includedBy.expandToDepth` | Command Palette; Included By title |
| Stop Includes Expansion | `cInsight.includes.stopExpansion` | Command Palette; Includes title |
| Stop Included By Expansion | `cInsight.includedBy.stopExpansion` | Command Palette; Included By title |
| Search Loaded Includes | `cInsight.includes.search` | Compatibility command (hidden) |
| Search Loaded Included By | `cInsight.includedBy.search` | Compatibility command (hidden) |
| Export Includes as Text | `cInsight.includes.exportText` | Command Palette; Includes title |
| Export Includes as JSON | `cInsight.includes.exportJson` | Command Palette; Includes title |
| Export Includes as Mermaid | `cInsight.includes.exportMermaid` | Command Palette; Includes title |
| Export Included By as Text | `cInsight.includedBy.exportText` | Command Palette; Included By title |
| Export Included By as JSON | `cInsight.includedBy.exportJson` | Command Palette; Included By title |
| Export Included By as Mermaid | `cInsight.includedBy.exportMermaid` | Command Palette; Included By title |
| Sort Document Symbols | `cInsight.documentSymbols.sort` | Command Palette; Document Symbols title |
| Lock Document Symbols Following | `cInsight.documentSymbols.lock` | Command Palette; Document Symbols title |
| Unlock Document Symbols Following | `cInsight.documentSymbols.unlock` | Command Palette; Document Symbols title |
| Refresh Project Files | `cInsight.projectFiles.refresh` | Command Palette; Project Files title |
| Sort Project Files | `cInsight.projectFiles.sort` | Command Palette; Project Files title |
| Lock Project Files Following | `cInsight.projectFiles.lock` | Command Palette; Project Files title |
| Unlock Project Files Following | `cInsight.projectFiles.unlock` | Command Palette; Project Files title |
| Search Text… | `cInsight.searchText` | Command Palette |
| Run Text Search | `cInsight.textSearch.run` | Command Palette; Search & Replace title |
| Cancel Text Search | `cInsight.textSearch.cancel` | Command Palette; Search & Replace title |
| Open Results Window | `cInsight.textSearch.openResults` | Command Palette; Search & Replace title |
| Go Back | `cInsight.history.back` | Navigation History title |
| Go Forward | `cInsight.history.forward` | Navigation History title |
| Expand All | `cInsight.callers.expandAll` | Callers title |
| Collapse All | `cInsight.callers.collapseAll` | Callers title |
| Expand All | `cInsight.callees.expandAll` | Callees title |
| Collapse All | `cInsight.callees.collapseAll` | Callees title |
| Expand All | `cInsight.supertypes.expandAll` | Supertypes title |
| Collapse All | `cInsight.supertypes.collapseAll` | Supertypes title |
| Expand All | `cInsight.subtypes.expandAll` | Subtypes title |
| Collapse All | `cInsight.subtypes.collapseAll` | Subtypes title |
| Expand All | `cInsight.includes.expandAll` | Includes title |
| Collapse All | `cInsight.includes.collapseAll` | Includes title |
| Expand All | `cInsight.includedBy.expandAll` | Included By title |
| Collapse All | `cInsight.includedBy.collapseAll` | Included By title |
| Collapse All | `cInsight.references.collapseAll` | Command Palette; References title |
| Collapse All | `cInsight.symbols.collapseAll` | Document Symbols title |
| Collapse All | `cInsight.status.collapseAll` | Project Diagnostics title |
| Expand All | `cInsight.bookmarks.expandAll` | Bookmarks title |
| Collapse All | `cInsight.bookmarks.collapseAll` | Bookmarks title |
| Expand All | `cInsight.references.expandAll` | Command Palette; References title |
| Expand All | `cInsight.symbols.expandAll` | Document Symbols title |
| Expand All | `cInsight.status.expandAll` | Project Diagnostics title |
| Refresh Context | `cInsight.context.refresh` | Context title |
| Refresh Code Preview | `cInsight.preview.refresh` | Code Preview title |
| Refresh References | `cInsight.references.refresh` | References title |
| Refresh Callers | `cInsight.callers.refresh` | Callers title |
| Refresh Callees | `cInsight.callees.refresh` | Callees title |
| Refresh Document Symbols | `cInsight.symbols.refresh` | Document Symbols title |

<!-- GENERATED COMMAND REFERENCE END -->
