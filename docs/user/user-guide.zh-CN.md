# C Insight 使用手册

本文对应 C Insight `0.25.13`。先介绍安装与快速开始，再按 16 个独立视图说明功能，随后介绍布局、浏览工具、更新机制、会话、配置与故障排查。源码、Issue 与发布包见 [GitHub 仓库](https://github.com/H9elix/c-insight)，交叉工具链配置另见[专项指南](cross-compilation.zh-CN.md)。

阅读导航：

1. [安装与运行准备](#prerequisites)
2. [快速开始与打开视图](#quick-start)
3. [各功能视图](#functional-views)
4. [视图布局与组合](#layouts)
5. [共性交互与浏览工具](#shared-interactions)
6. [关系图（Relationship Graph）](#relationship-graph)
7. [总体更新逻辑](#update-model)
8. [工作区会话与状态恢复](#workspace-sessions)
9. [底部可靠性状态栏](#reliability)
10. [日志与性能排查](#logs-and-performance)
11. [全部配置参数](#configuration)
12. [配置示例与交叉编译](#configuration-examples)
13. [常见问题](#troubleshooting)
14. [语义证据与数据格式兼容性](#evidence-and-formats)
15. [能力边界与性能基线](#limitations)
16. [功能与状态参考](#reference-matrices)
17. [完整命令参考](#command-reference)

<a id="1-运行要求"></a>

<a id="prerequisites"></a>

## 1. 安装与运行准备

### 1.1 运行要求

- VS Code 1.95 或更高版本。
- 使用默认引擎时需要 `clangd` 20 或更高版本；使用微软引擎时需要在相同的 Local/Remote 扩展宿主中安装 Microsoft C/C++（`ms-vscode.cpptools`）。
- 支持本地文件夹、多根工作区、WSL、Remote SSH 和容器；扩展与分析引擎应安装在源码所在的扩展宿主中。
- 使用编译语义引擎时强烈建议提供 `compile_commands.json`；内置索引不要求外部语言服务或编译数据库。

### 1.2 界面语言

C Insight 使用 VS Code 官方本地化机制，界面语言自动跟随 VS Code 的显示语言：

- VS Code 使用简体中文（`zh-cn`）时，C Insight 使用简体中文；
- VS Code 使用英文或尚未提供翻译的语言时，C Insight 回退到英文；
- 在命令面板执行 **Configure Display Language（配置显示语言）** 并重新加载窗口，即可切换语言；C Insight 不单独提供语言设置。

命令、视图名称、欢迎操作和配置说明由 VS Code 在扩展激活前完成本地化；通知、树节点、状态栏和自定义 Webview 等运行时内容由扩展的语言资源提供。函数名、文件路径、命令 ID、配置 ID、JSON 字段和 clangd/cpptools 原始日志不会被翻译。

### 1.3 安装、引擎选择与扩展信息

开发者与维护者为 `H9elix`，许可证为 MIT。公开源码和 Issue 位于 `https://github.com/H9elix/c-insight`；安全漏洞应通过仓库 Security 页面私密报告，不得创建公开 Issue。C Insight 不包含遥测，也不会把源码上传到 C Insight 服务；完整边界见随扩展提供的 `PRIVACY.md` 与 `SECURITY.md`。

命令面板执行 **C Insight: About** 可查看或复制插件版本、开发者、分析引擎、许可证、VS Code/平台/Remote 类型和隐私摘要，也可直接打开本使用手册。

新用户未配置引擎时，首次打开 C/C++ 文件或请求分析会出现“选择分析引擎…”（Select Analysis Engine…）。选择 clangd 可使用编译器级分析，内置索引无需另装工具，Microsoft C/C++ 使用同一扩展宿主中的微软提供程序（Provider）。取消后可通过黄色状态栏重新选择，工程文件和文本搜索仍可使用。

保存范围默认是“仅当前工作区”（This Workspace Only），也可明确选择“设为用户默认”（Set as User Default）。未打开文件夹时只能设置用户默认值。切换后按提示重新加载窗口。已有配置继续按 VS Code 的优先级生效；其他未配置的工程使用用户默认值，没有用户默认值时使用 clangd。

从 GitHub 下载时，有平台专用包则优先选择：Windows 对应 `win32-x64` 或 `win32-arm64`；Linux 对应 `linux-x64`、`linux-arm64` 或 `linux-armhf`（32 位 ARM）；macOS 对应 `darwin-x64`（Intel）或 `darwin-arm64`（Apple Silicon）。专用包只携带该平台的搜索程序；`universal` 包保留全部 12 种内置搜索程序，无平台后缀的 VSIX 也是通用包。应按扩展宿主选择，例如 Windows 连接 x64 WSL 时选择 `linux-x64`，SSH 连接 ARM64 Linux 时选择 `linux-arm64`。下载后使用 `SHA256SUMS` 中对应文件名的条目校验。通用包表示合并分发已有平台资源，不表示支持纯浏览器版 VS Code 或任意操作系统。

如果 clangd 不在 `PATH` 中，可设置：

```json
{
  "cInsight.clangd.path": "/usr/bin/clangd-20"
}
```

要使用微软 C/C++ 引擎，先确认 Microsoft C/C++ 扩展安装在 C Insight 所在的同一个扩展宿主中；Remote SSH 场景必须安装在远端。然后在工作区设置中写入：

```json
{
  "cInsight.engine": "microsoft"
}
```

执行 **Developer: Reload Window** 后生效。微软模式不会启动 C Insight 自带的 clangd；定义（Definition）、声明（Declaration）、引用（References）、悬停信息（Hover）、签名帮助（Signature Help）、文档符号（Document Symbols）/工作区符号（Workspace Symbols）、调用者（Callers）、被调用者（Callees）和代码预览（Code Preview）语义令牌通过 VS Code 公共提供程序命令获得。包含文件（Includes）/被包含关系（Included By）仍由 C Insight 自己解析文件。

该模式第一次成功启用时会显示一次提示，说明 **Microsoft C/C++ language service (cpptools)** 是 C Insight 的语义分析提供方，并且它的性能和查询结果可能与 clangd 不同。提示状态保存在当前 VS Code 扩展宿主的全局状态中，后续启动不再重复弹出；本地和远程扩展宿主的状态彼此独立。

选择 `"cInsight.engine": "builtin"` 并重新加载窗口，可直接浏览源码而不安装其他工具。内置索引支持基础 C/C++ 定义、声明、符号、引用与调用关系，确认后在工作线程建立索引，默认缓存到工程的 `.c-insight/index/`；多根工作区集中存入第一个目录。工程不可写时仅使用内存，不向其他位置保存。它保留条件编译分支，不执行完整宏展开、重载或模板语义分析；编辑器和代码预览按索引区分形参、局部变量、成员、函数和宏等符号，类型层次暂不支持。配置、缓存清理和准确性说明见 [内置索引](builtin-index.zh-CN.md)。

内置索引自动接入编辑器。暂缓建库时可查看大纲（Outline）、面包屑（Breadcrumbs）及当前文档符号。建立索引后，使用 F12 转到定义、Shift+F12 查找所有引用、Ctrl+T 查找工作区符号、Ctrl+Space 触发补全，还可查看声明、悬停签名和调用层次（Call Hierarchy）。光标所在符号在当前文件中统一高亮，不区分读写。外部 clangd 或 Microsoft C/C++ 语言服务运行时，原生编辑器接入暂停，C Insight 视图仍查询内置索引。详见[编辑器导航与补全](builtin-index.zh-CN.md#21-编辑器导航)。

首次在新工程中打开 C/C++ 源码或执行分析查询时，黄色状态栏显示 `C Insight: 未建立索引`。选择“建立索引”开始扫描；“暂不建立”或关闭提示会推迟到下次打开窗口；“此工程不再提示”会记住选择；“切换分析引擎…”可以改用其他引擎。以后可单击状态栏或执行“C Insight：更新内置索引”开始建立。 未建立索引时仍可查看当前文件的文档符号、浏览工程文件和搜索文本。

对于元素类型明确的结构体数组或指针，`p[i].id` 和 `ctrl->items[i].id` 可指向同一字段。查询赋值 `p[i].id = id` 时，左侧字段与右侧同名形参各自显示引用。

重新打开工程时，内置索引按需核对文件，复用未变化的模型。若已授权的工程缺少可用快照，右下角会询问是否重建。选择“重建索引”开始扫描；选择“暂不重建”或关闭通知后仍可查看文档符号。之后单击黄色状态栏 `C Insight: 需要重建索引` 即可重建或切换引擎。

设置界面名称为“内置索引（Built-in Index）”。引擎仅接受 `clangd`、`microsoft`、`builtin`；旧值 `tree-sitter` 或其他无效值会提示错误，不会静默启动 clangd。运行中填入无效值时继续使用当前引擎，请修正后重新加载窗口。旧名称标记的浏览会话不恢复，书签仍独立保存。

内置索引默认沿用资源级 `files.encoding` 和自动猜测设置。保留 UTF-8 作为新文件的默认编码时，可在混合工程中开启 `cInsight.builtin.gb18030Fallback`，让索引先校验 UTF-8，再尝试 GB18030。少量中文注释也能参与解码。具体规则见[内置索引指南](builtin-index.zh-CN.md#35-指定索引编码)。

内置索引中，已识别的函数式宏以 `MACRO(...)` 直接调用时优先于同名局部变量；变量声明、普通读写及 `(MACRO)(...)` 形式的函数指针调用仍按变量作用域关联。该规则保持宏自身身份，不执行宏展开或条件分支求值。

保存源码后按文件准备增量更新；已有索引时，普通查询不等待整轮构建，继续使用上一版已提交结果。更新由独立构建线程完成，提交后不主动重绘现有视图；下一次主动移动光标、展开节点或查询使用新索引。状态栏提示后台更新及结果可能滞后，工程诊断区分可用代次、更新状态和缓存的待保存／保存中／已保存。未保存内容继续优先，不写入快照；旧查询位置对应文件已变化时提示刷新，不直接跳到过期行号。手动“C Insight：刷新”保留现有显示并等待最新索引；首次没有可用索引、工作区或范围配置变化时也需等待核对。已有兼容缓存可以先查询再后台核对，详细触发及资源规则见[扫描与缓存](builtin-index.zh-CN.md#4-扫描与缓存)。

内置索引处理文件时，底部状态栏显示 `C Insight: Indexing` 和进度百分比，无法计算百分比时用阶段名代替百分比。悬停可查看当前阶段、已用时间（分:秒）、已处理文件数、解析／复用／跳过数量及上一版索引是否可查。手动更新或重建索引时也使用状态栏，不弹出常驻进度通知。增量更新持续满 1 秒才显示进行中的提示。任务结束后，悬停首行显示上次成功建立或重建索引的完成时刻和耗时，例如 `内置索引 · 上次重建索引：2026-12-14 14:36:08（耗时 0:26.512）`。时刻采用扩展宿主的本地时区；后续全量核对、增量更新分别计时。记录保留在当前窗口和索引范围内，计时截止到内存索引可查询，不含后台快照写盘。

索引维护命令可从命令面板、工程诊断标题栏及索引详情执行：**更新内置索引**完整核对并重用未变化模型；**强制重建内置索引…**确认后重新解析全部纳入范围的文件，不重用旧磁盘模型或解析树。两者作用于全部工作区根，期间旧索引仍可查询，完成后不主动刷新结果；内存提交即可结束进度，快照继续后台保存。重复任务合并，保存通知保留，范围变化要求重新执行；失败保留旧索引，跳过及仅内存状态在工程诊断中说明。clangd 模式统一显示**重启 clangd**；旧“重启后台索引”入口隐藏，兼容 ID 的分发规则见内置索引指南。

### 1.4 提供程序冲突与最小影响配置

C Insight 只把实际启用的语言服务视为冲突，而不只判断扩展是否已激活：

- `ms-vscode.cpptools` 已激活，但当前资源的 `C_Cpp.intelliSenseEngine` 为 `disabled` 时，不视为冲突。
- `llvm-vs-code-extensions.vscode-clangd` 已激活，但当前资源的 `clangd.enable` 为 `false` 时，不视为冲突。

因此，`C_Cpp.intelliSenseEngine=disabled` 只关闭 Microsoft IntelliSense，不能关闭 LLVM clangd 扩展。C Insight 使用自带 clangd 引擎时若 LLVM clangd 也启用，仍会正确提示该扩展可能造成重复导航和索引。

冲突提示提供 **Disable for This Workspace**、**Open Settings** 和 **Ignore for Workspace**。快捷关闭不会修改本地或远程的全局用户设置，而是使用 VS Code 的 Workspace 作用域。LLVM 扩展将 `clangd.enable` 声明为窗口级设置，VS Code 不允许把它写入 Workspace Folder，因此不能进一步缩小到多根工作区中的单个根目录：

- 单文件夹本地、WSL 或 SSH 窗口写入该工程的 `.vscode/settings.json`。
- 多根窗口写入共享 `.code-workspace` 的 `settings`。
- 没有工作区文件夹时不提供快捷关闭，只提供 Open Settings。

确认消息会显示实际目标 URI 或说明多根影响范围。操作按冲突类型设置 `C_Cpp.intelliSenseEngine=disabled` 或 `clangd.enable=false`，全部成功后才提示 Reload Window；失败时显示错误并提供 Open Workspace Settings。工作区设置可能被 Git 跟踪并影响使用该工程的其他成员，确认前应留意设置文件变更。

Microsoft 引擎启动检查若确认 LLVM clangd 仍启用，不会再同时弹出普通提供程序警告和通用启动失败，而只显示一条专用错误。选择 **Disable LLVM clangd for This Workspace** 会按上述目标写入 `clangd.enable=false`、记录原值并提示 Reload Window。这个设置只关闭 LLVM clangd 扩展的语言服务；Microsoft 模式本来就不会启动 C Insight 自己管理的 clangd，也不会删除系统中的 clangd 可执行文件。其他 Microsoft 启动失败仍打开对应的 Microsoft C/C++ 设置，不会建议无关的 clangd 修改。

反向场景同样处理：当 `cInsight.engine=clangd`、活动编辑器是 C/C++，并且 cpptools 扩展在当前扩展宿主可用且有效 `C_Cpp.intelliSenseEngine` 不是 `disabled` 时，C Insight 会提示关闭当前 Workspace 的 Microsoft IntelliSense。检测不再依赖 cpptools 是否已经完成 `isActive` 切换，因此不会遗漏两个扩展同时响应 `onLanguage` 的启动时序；它也不会为了检测而主动激活 cpptools。活动编辑器、相关设置或扩展列表变化后会重新检查，同一组冲突在当前会话内不会重复弹窗。确认关闭会写入：

```json
"C_Cpp.intelliSenseEngine": "disabled"
```

C Insight 的 clangd 模式核心定义（Definition）、引用（References）和调用层次（Call Hierarchy）请求直接发给自管 clangd；但编辑器导航、补全、诊断以及通过 VS Code 提供程序获取的预览语义令牌仍可能被其他已启用提供程序影响，因此仍建议关闭竞争服务。

快捷关闭会在当前工作区状态中记录原来的目标层级值。执行 **C Insight: 恢复提供程序设置（Restore Provider Settings）** 时，只有仍保持 C Insight 写入值的设置才会恢复；用户之后手动修改过的设置会跳过，避免覆盖新选择。恢复后同样需要 Reload Window。恢复写入失败的记录会保留，以便修正环境后重试。

微软模式的明确限制：

- 类型层次（Type Hierarchy）暂不可用，因为 VS Code 没有公开稳定的类型层次提供程序执行命令；窗口会显示查询失败原因，不会伪造结果。
- 不显示 clangd 版本、进程日志或 clangd 后台索引进度；微软扩展的进程和索引生命周期由该扩展管理。
- VS Code 提供程序命令不能指定某个提供程序。请不要再启用其他会注册 C/C++ 语义提供程序的扩展，以免结果被聚合。
- 已派发给微软提供程序的查询没有公开的中途取消参数。C Insight 仍会取消排队请求并丢弃过期结果，但不能保证终止微软扩展内部已经开始的工作。
- 引用的 Read/Write 证据取决于文档突出显示（Document Highlights）；若微软提供程序只返回 Text，C Insight 会使用保守的语法推断并降低证据强度。

<a id="quick-start"></a>

## 2. 快速开始与打开视图

### 2.1 首次使用流程

在命令面板执行 **C Insight：入门指南（Getting Started）** 或从“关于”中打开 VS Code 原生的六步引导。执行 **C Insight：打开用户手册（Open User Guide）** 可随时查看完整说明。

1. 打开工程目录。使用 WSL、SSH 或容器时，先连接到源码所在的环境。
2. 打开任意 `.c`、`.cc`、`.cpp` 或 `.cxx` 文件。首次使用时按提示选择分析引擎、保存范围并重新加载窗口。
3. 使用 clangd 时建议生成 `compile_commands.json`；使用内置索引时选择“建立索引”；使用 Microsoft C/C++ 时启用 IntelliSense。
4. 在状态栏查看进度，或执行 **C Insight：检查工程配置（Check Project Setup）** 查看下一步操作或进入工程诊断。
5. 在命令面板或 C/C++ 编辑器右键菜单执行 **C Insight：打开视图…（Open View…）**，选择需要的栏目，再将光标放在函数、变量或类型名称上。
6. 使用上下文（Context）、代码预览（Code Preview）、引用（References）、调用者（Callers）和被调用者（Callees）浏览关系。
7. 如果结果异常，单击底部 C Insight 状态栏。出现处理菜单时，按提示修复或选择“打开工程诊断”（Open Project Diagnostics）。

CMake 工程可使用：

```sh
cmake -S . -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
```

生成的文件通常是：

```text
build/compile_commands.json
```

交叉编译工程必须使用真实目标工具链生成数据库；目标架构、sysroot、query driver、Remote 路径和 Microsoft 模式的独立配置见[交叉编译与嵌入式工程配置](cross-compilation.zh-CN.md)。

### 2.2 查找和打开视图

“C Insight：打开视图…”使用 VS Code 原生快速选择框，按清单顺序显示 16 个独立视图及用途，随后列出最多四个已启用的组合视图（Combined Views）和创建／管理入口。输入可匹配中文名称、英文名称和用途。移动候选焦点或取消不会打开栏目；确认独立视图时直接打开该原生栏目，不会跳到组合中的同名功能。选择已有组合会打开对应槽位，自定义名称重复时可用槽位编号区分。没有组合时，管理入口会询问是否创建；创建沿用四个槽位的上限。

| 独立视图 | 主要用途 |
| --- | --- |
| 上下文（Context） | 符号摘要及定义／声明链接 |
| 代码预览（Code Preview） | 查看源码位置并继续浏览定义 |
| 引用（References） | 分类、分组和筛选符号使用位置 |
| 调用者（Callers） | 查看传入调用及准确调用点 |
| 被调用者（Callees） | 查看当前函数直接调用或显式引用的函数 |
| 父类型（Supertypes） | 浏览 C++ 基类型，需要 clangd |
| 子类型（Subtypes） | 浏览 C++ 派生类型，需要 clangd |
| 包含文件（Includes） | 查看当前文件包含的文件 |
| 被包含关系（Included By） | 查看哪些文件包含当前文件 |
| 导航历史（Navigation History） | 返回已浏览的代码位置 |
| 书签（Bookmarks） | 保存和整理常用位置 |
| 符号搜索（Symbol Search） | 搜索工作区符号 |
| 文档符号（Document Symbols） | 浏览当前文档的符号 |
| 工程文件（Project Files） | 搜索和排序工作区文件 |
| 工程诊断（Project Diagnostics） | 查看引擎、编译配置和运行状态 |

首次实际显示任一独立视图或已启用组合视图时，会出现一次非模态提示，提供“打开视图…”按钮；恢复出的栏目、导航历史和书签同样计入。仅激活扩展、打开源码文件或打开选择框不会触发提示。关闭通知也算已提示，标记保存在当前扩展宿主／配置文件的全局状态中，不按版本重置或同步，本地、WSL 和 SSH 各自记录；已有安装也会提示一次。引导不会自动打开其他栏目或调整布局。

选择框本身不发起分析查询；打开栏目后按原有可见性规则加载对应内容。拖动归组、视图位置和已保存布局仍由 VS Code 管理。

<a id="functional-views"></a>

## 3. 各功能视图

本章按界面名称介绍 16 个独立视图。组合布局、关系图、会话恢复及共性操作分别在后续章节说明。

<a id="view-context"></a>

<a id="41-上下文context"></a>

### 3.1 上下文（Context）

#### 3.1.1 摘要内容与更新

上下文显示当前光标符号的摘要：

- 符号名
- 限定名，例如 `Namespace::Class::method`
- 类型或函数签名
- 定义（Definition）
- 声明（Declaration）
- 引用（References）数量
- 调用者（Callers）数量
- 被调用者（Callees）数量
- 当前文件和行号

基础信息优先显示，引用和调用者（Caller）/被调用者（Callee）数量可能稍后更新。查询期间会显示 `References loading…`、`Callers loading…` 或 `Callees loading…`。

#### 3.1.2 上下文（Context）固定（Pin）

标题栏固定会暂停整个自动上下文跟随链路，因此也会暂停由光标移动触发的代码预览（Code Preview）、引用（References）、调用者（Callers）和被调用者（Callees）更新。

固定后仍可使用查找所有引用（Find All References）、显示传入调用（Show Incoming Calls）、显示传出调用（Show Outgoing Calls）或刷新（Refresh）显式查询。固定/取消固定（Unpin）按钮使用固定位置，切换时不会移动。

上下文固定只在当前 VS Code 会话有效。

<a id="view-preview"></a>

<a id="42-代码预览code-preview"></a>

### 3.2 代码预览（Code Preview）

#### 3.2.1 显示内容与初始定位

代码预览是共享源码预览窗口，可显示：

- 定义（Definition）
- 声明（Declaration）
- 引用（Reference）
- 调用者（Caller）
- 被调用者（Callee）定义
- 被调用者调用位置（Call Site）

内容区采用“单行头部＋代码区”：头部合并预览类型、符号名、文件名及目标行号，文件路径或类型重复时省略重复标题。悬停头部可查看完整路径；窄栏优先显示文件位置，较长的名称按需省略，完整信息仍在提示中。滚动代码不会改变头部的目标行号。

光标跟随可调用符号时，C Insight 会同时比较分析引擎返回的定义（Definition）与声明（Declaration），优先预览不等于声明的函数实现位置。若索引尚未提供实现，代码预览先以声明模式显示提供程序位置；clangd 后台索引完成后会执行一次仅包含定义和声明的升级查询，Microsoft 模式还会在 2 秒和 10 秒进行最多两次同类重试。移动光标会取消旧重试；锁定代码预览、固定上下文或者已经在预览内滚动/按下指针时，不会自动替换当前内容。此时其他窗口仍可接受更精确的定义，代码预览要等新的编辑器目标或显式刷新后才恢复跟随。外部库只有声明时会继续保留声明回退，不伪造定义。

目标符号或范围会精确突出显示，并显示目标前后的源码行；淡蓝色整行背景表示当前定位行。每一行源码使用 HTML `<code>` 元素承载，但 C Insight 会显式清除 VS Code Webview 为预格式文本提供的灰色背景、内边距和圆角，不会再让普通代码行看起来被透明框覆盖。长代码行可以横向滚动，滚动条位于预览代码区域底部。

#### 3.2.2 上下文加载与滚动

默认情况下，新目标会在显示前先准备上下各一个 `loadBatchLines` 批次的源码，上下文不足时到文件边界为止，并受 `maximumLoadedLines` 限制。代码区域在首次布局和按照 `linesBefore` 定位期间保持隐藏，定位完成后一次显示，因此目标代码和滚动条直接出现在最终初始位置。滚动到距离已加载边界约一个视窗时会提前加载下一批源码；如果极端情况下第一次滚轮操作仍到达未加载边缘，则会在新增代码插入后继续执行这次滚轮位移。新增代码行直接插入现有预览，不会重建整个窗口；向上插入以及达到行数上限后裁剪远端代码时，会保留当前可见代码和横向滚动位置。被裁剪的代码不是永久丢失，滚回对应方向时会再次加载。

头部信息图标（ⓘ）的悬停提示显示已加载行范围、文件总行数及文件开头／结尾状态，不再单独占用底部一行。加载上下文时图标显示活动状态；加载失败时出现警告图标和“加载失败”，悬停可查看完整错误。状态变化保持头部高度不变，不挤动代码区域。快速连续滚动时只保留一个正在执行的请求，并合并等待中的最新方向。返回先前的代码预览历史目标时，默认恢复该目标的已加载范围、垂直锚点和横向位置；源码修改后会清除该文件的旧滚动位置。

#### 3.2.3 预览内鼠标操作

- 单击预览代码中的符号：继续在代码预览（Code Preview）中查看该符号的定义（Definition）。
- 鼠标停在 clangd 识别为可导航的函数、变量、类型、成员或宏等符号上时，光标会变成手形；关键字、运算符、字面量和注释仍显示文本光标。
- 双击预览代码或代码区空白：在主编辑器中打开对应位置；行尾、行号区域或已加载代码上下方的空白会定位到对应或最近的已加载行。该跳转引起编辑器切换时会保留当前预览，不会因为落点暂时没有可解析符号而立即清空。

#### 3.2.4 工具栏

- `‹`、`›`：在当前组内循环切换上一项、下一项。只有一项时隐藏这两个按钮。
- `1/3 ▾`：查看当前项在组内的序号和总数，单击打开候选列表。可按名称、作用域或文件路径筛选。单击结果或按回车切换预览；按 Esc 取消。行尾按钮可直接在编辑器中打开对应位置。
- `←`：回到上一条预览历史。
- `→`：前进到下一条预览历史。
- `⌖`：锁定/解锁预览（Lock/Unlock Preview）。
- `⧉`：复制选中的代码；没有选择时复制完整预览片段。
- `Path`：复制文件路径和行号。
- `↗`：在主编辑器中打开当前预览位置。

跟随编辑器光标、单击上下文中的定义或声明、单击预览内符号时，预览会保留这次查询的候选位置。切换候选只改变代码预览，不移动编辑器光标，也不改变调用者、被调用者和引用。锁定预览后仍可以手动切换。

列表分为“候选定义”“声明”和“工程中的其他同名符号”，勾号标明当前预览。每组单独计数，`1/1 ▾` 表示当前组只有一个位置，仍可打开列表查看其他组。相同文件、相同行列的结果只列一次。列表先显示已有结果，打开时再向当前分析引擎查询工程符号，按区分大小写的标识符精确匹配，其他同名项按路径和行号排列。比如查询 `init`，可以查看另一文件里的私有 `init`，不包含 `init_device`。

工程同名项用于对照源码，不代表原调用点可解析到这些位置。可见范围取决于引擎索引和当前编译配置。补充查询失败时仍可选择已有候选，重新打开列表可重试。

这些按钮与预览信息位于同一行。窄栏优先保留候选入口，工具栏可独立横向滚动。键盘聚焦时自动显示目标按钮，不滚动代码或外层视图。

#### 3.2.5 锁定与显式预览优先级

锁定预览只阻止编辑器光标的自动更新。锁定后仍允许：

- 单击预览代码继续查看定义（Definition）。
- 从引用（References）、调用者（Callers）或被调用者（Callees）手动选择新位置。
- 使用预览历史、复制和打开操作。

单击树节点、导航历史、关系图节点或代码预览内符号后，该显式选择会暂时取得代码预览的更新权。在代码预览内滚动或按下鼠标/触控指针也会取得相同所有权，避免正在阅读的源码被迟到的详情或定义升级重置。完全相同 URI 和目标范围的重复结果只更新标题元数据，不重建 Webview。此前光标符号尚未完成的引用详情、调用数量或定义升级重试仍可更新各自窗口，但不能再把代码预览切回旧符号的定义。随后用鼠标或方向键主动移动编辑器光标，或者执行显式刷新/查询时，新上下文会重新取得代码预览更新权。仅仅展开或显示另一个 C Insight 窗口不会夺走当前显式预览；锁定（Lock）仍具有更高优先级。

#### 3.2.6 语义着色与配色

在内置索引模式下，代码预览使用随包提供的 C/C++ TextMate 语法对当前文档着色，包含未保存的修改。文件超过 2 MiB、单批语法着色超过 250 ms 或分词失败时，预览改用逐行词法着色。首屏和滚动加载的代码默认叠加[内置索引的符号分类](builtin-index.zh-CN.md)，等待上限为 `cInsight.codePreview.semanticTokenTimeout` 和 250 ms 中的较小值。超时或关闭语义着色后仍显示语法颜色。

在 clangd 和微软模式下，代码预览（Code Preview）默认通过 VS Code 的文档语义令牌（Semantic Tokens）命令复用当前 C/C++ 文档已注册的语义令牌提供器。使用 C Insight 自带 clangd 时，函数、方法、变量、参数、类型、命名空间和宏等分类来自同一 clangd；关键字、字符串、数字和注释等未被语义令牌覆盖的区间继续使用轻量词法高亮。语义请求暂不可用时会自动退回纯词法高亮，不影响预览和导航。语义令牌提供器超过 `cInsight.codePreview.semanticTokenTimeout` 仍未返回时也会执行相同回退，避免大型跨文件目标的着色请求阻塞定义预览。

默认的主题配色（Theme）使用公开的 VS Code 颜色变量映射语义类别，因此可能与编辑器最终配色不同。

通过 `cInsight.codePreview.colorScheme` 选择主题配色 `"theme"`（默认）、固定深色（Fixed Dark）`"fixed-dark"` 或固定浅色（Fixed Light）`"fixed-light"`。固定模式同时设定源码背景、普通文字、行号、目标行和目标符号颜色，不随 VS Code 明暗主题改变；预览标题及工具栏仍跟随 VS Code 主题。配色设置适用于 TextMate 语法类别、语义类别和词法回退，保留参数/只读斜体与弃用删除线。

`cInsight.codePreview.tokenColors` 可在任意模式下覆盖指定类别，其余类别沿用所选模式。每个键独立生效，例如 `function` 不会同时修改 `method`，`type` 不会同时修改 `class` 或 `struct`。仅接受不含透明度的六位十六进制颜色 `#RRGGBB`；无效值回退到预设并给出一次去重提示，不会作为 CSS 执行。下面示例只覆盖部分颜色，其余沿用固定深色；完整默认表和配置说明见下方，验收边界见[固定配色使用与验证](../validation/code-preview-fixed-colors.zh-CN.md)。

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

只修改这两个配色项或切换 VS Code 主题时，可见预览只替换样式，不重建源码、不清缓存、不重新请求语义令牌，也不改变滚动位置、历史和锁定状态。隐藏窗口不处理配色消息；重新显示或新页面准备完成时读取最新配置。

<a id="code-preview-default-colors"></a>

##### 3.2.6.1 固定预设的默认颜色

当 `cInsight.codePreview.tokenColors` 未设置或为 `{}` 时，固定预设使用以下 22 类颜色。`theme` 模式使用当前主题公开变量，因此没有跨主题固定的十六进制颜色表。类别由提供程序决定；词法回退没有识别到的标识符使用普通文字色。

| 类别键 | 中文含义 | 固定深色 | 固定浅色 |
| --- | --- | --- | --- |
| `namespace` | 命名空间 | `#4EC9B0` | `#267F99` |
| `type` | 类型 | `#4EC9B0` | `#267F99` |
| `class` | 类 | `#4EC9B0` | `#267F99` |
| `struct` | 结构体 | `#4EC9B0` | `#267F99` |
| `interface` | 接口 | `#4EC9B0` | `#267F99` |
| `enum` | 枚举 | `#4EC9B0` | `#267F99` |
| `typeParameter` | 类型参数 | `#4EC9B0` | `#267F99` |
| `function` | 函数 | `#DCDCAA` | `#795E26` |
| `method` | 方法 | `#DCDCAA` | `#795E26` |
| `variable` | 变量 | `#9CDCFE` | `#001080` |
| `parameter` | 参数 | `#9CDCFE` | `#001080` |
| `property` | 成员 | `#9CDCFE` | `#001080` |
| `enumMember` | 枚举项 | `#B5CEA8` | `#098658` |
| `event` | 事件 | `#9CDCFE` | `#001080` |
| `macro` | 宏 | `#C586C0` | `#AF00DB` |
| `label` | 标签 | `#C8C8C8` | `#000000` |
| `decorator` | 装饰器 | `#DCDCAA` | `#795E26` |
| `keyword` | 关键字 | `#C586C0` | `#0000FF` |
| `string` | 字符串 | `#CE9178` | `#A31515` |
| `comment` | 注释 | `#6A9955` | `#008000` |
| `number` | 数字 | `#B5CEA8` | `#098658` |
| `operator` | 运算符 | `#D4D4D4` | `#000000` |

源码区域也有固定预设，以下元素不是 `tokenColors` 可配置的类别键：

| 源码区域元素 | 固定深色 | 固定浅色 |
| --- | --- | --- |
| 源码背景 | `#1E1E1E` | `#FFFFFF` |
| 普通文字／未分类标识符 | `#D4D4D4` | `#000000` |
| 行号 | `#858585` | `#6E7681` |
| 目标行背景 | `#264F78` | `#DCEBFA` |
| 目标行左边线 | `#007ACC` | `#007ACC` |
| 目标符号背景 | `#5B4B18` | `#FFF2B2` |
| 目标符号轮廓 | `#D7BA7D` | `#B89500` |

##### 3.2.6.2 settings.json 配置与恢复

将前面的自定义示例合并进现有 `settings.json`，不要替换其他工程配置。只影响当前工程时，建议使用工作区的 `.vscode/settings.json`；这些设置不修改主编辑器的主题。`function` 和 `method` 等键独立；修改 `variable` 不会连带改变 `parameter` 或 `property`，示例中的成员颜色来自单独的 `property` 覆盖。

只使用固定浅色默认值、不保留任何类别覆盖时：

```json
{
  "cInsight.codePreview.colorScheme": "fixed-light",
  "cInsight.codePreview.tokenColors": {}
}
```

改成 `fixed-dark` 可使用固定深色；要恢复默认主题映射，将 `colorScheme` 改成 `theme` 并将 `tokenColors` 设为 `{}`。只删除一个类别键则仅恢复该类别的预设颜色。

<a id="view-references"></a>

<a id="43-引用references"></a>

### 3.3 引用（References）

#### 3.3.1 分类与证据

引用显示当前符号的所有引用，并尝试分类为：

- 定义（Definition）
- 声明（Declaration）
- Function Call
- Read
- Write
- Read/Write
- Address
- Other 引用（Reference）
- Macro 相关引用

分类优先使用当前分析引擎提供的 Document Highlight，再结合保守的源码语法判断。指针副作用、模板、重载运算符、宏展开等复杂情况会附带相应的推断置信度。

每条已解析的引用都带有可追溯的分类证据。将鼠标悬停在引用节点上可查看：

- Classification：最终分类结论。
- Confidence：`Semantic`、`Syntax`、`Inferred` 或 `Unknown`。
- Evidence source：`clangd-result`、`clangd-highlight`、`source-syntax`、`clangd-signature`、`symbol-metadata` 或 `fallback`。
- Rule：稳定的规则标识，例如 `access.highlight-read`。
- Summary：该规则为何得出当前结论的说明。

其中三个以 `clangd-` 开头的来源名是为保持已有导出兼容而保留的稳定内部标识；在 Microsoft 模式下，其说明分别代表当前分析引擎的语义结果、Document Highlight 和签名帮助（Signature Help），并不表示后台又启动了 clangd。文本导出使用紧凑的 `来源:规则` 形式；JSON 导出在 `classification.evidence` 中保留完整的 `source`、`rule` 和 `summary`，便于脚本审计或后续分析。一个宏引用可能同时包含“宏来源”和“读写类型”两条证据。

对于指针和 C++ 引用参数，C Insight 额外区分：

- `Read · Pointee Write`：读取指针值，但写入的是所指对象，不表示指针变量本身被赋值。直接的 `*pointer = ...` 或 `pointer->field = ...` 使用语法置信度。
- `Read/Write · Reference Write (inferred)`：当前分析引擎的签名帮助表明实参对应可变 `T&` 参数，调用可能通过引用修改对象。
- `Read · Pointee Write (inferred)`：实参对应可变 `T*` 参数，参数类型允许被调函数修改所指对象。

`const T&`、`const T*` 和 `T&&` 不会被上述保守规则标成可变副作用。参数类型只说明“允许修改”，不能证明函数体一定发生写入，因此跨调用点结果使用 `Inferred`。

C++ 重载运算符的调用位置通常只显示 `+`、`[]`、`()` 等符号，并不存在普通函数名。查询符号由当前分析引擎标识为 `operator...`，且引用范围与对应运算符 token 匹配时，引用会显示 `Function Call (inferred)`，证据规则为 `role.overloaded-operator-call`。这不会把同一行中无关的标点当成该运算符调用。

#### 3.3.2 模板与宏来源

C Insight 会检查当前分析引擎返回的定义（Definition）和声明（Declaration）：

- 定义行为 `#define` 时，引用证据 `macro.symbol` 的 `origin` 指向宏定义的 URI、行和列。
- 定义或声明附近存在 `template <...>` 时，结果增加 `Template` 标签，并以 `template.declaration` 记录模板声明来源。
- 位于预处理指令本身的引用仍额外记录 `macro.directive`。

悬停提示会显示 `Origin`；文本导出采用 `来源:规则@Origin`，JSON 则在每条 evidence 的 `origin` 字段保存来源。该分析说明符号从哪个声明产生，不尝试完整重建编译器的宏展开栈或每个模板实例化步骤。

#### 3.3.3 分组方式

标题栏 Change 引用（Reference） Grouping 提供：

| 值 | 含义 |
| --- | --- |
| `file` | 按文件分组 |
| `directory` | 按目录和文件分组 |
| `function` | 按引用所在函数分组 |
| `type` | 按定义（Definition）、Call、Read、Write 等引用类型分组 |
| `confidence` | 按 Semantic、Syntax、Inferred、Unknown 置信度分组 |
| `evidence` | 按最终分类规则的证据来源分组 |
| `flat` | 不分组，显示平铺列表 |

分组选择保存到工作区配置。`cInsight.references.autoExpandGroups` 控制文件、目录、函数、引用类型、置信度和证据来源模式是否在生成结果时自动展开全部分组，默认值为 `false`，即默认折叠；`flat` 模式没有分组节点。切换该设置会立即重新发布当前引用树，只显示已经生成的引用子项，不会产生额外的 clangd 或 Microsoft C/C++ language service (cpptools) 查询。用户仍可执行展开/折叠所有引用分组（Expand/Collapse All Reference Groups）临时改变当前树。

#### 3.3.4 范围过滤

Change 引用（Reference） Scope 提供：

| 范围 | 含义 |
| --- | --- |
| All | 所有未被排除的结果 |
| Workspace | 只显示当前工作区内文件 |
| Current Directory | 只显示活动文件同目录的结果 |
| Current File | 只显示活动文件中的结果 |

范围选择不写入 VS Code 工作区配置。启用工作区会话恢复（Workspace Session Restore）时，它会保存在 C Insight 工作区浏览快照中，并在重新打开同一工作区后恢复；关闭会话恢复时，它只保留到当前扩展运行结束。

#### 3.3.5 搜索、分页和导出

- Filter 引用（References）：匹配源码、文件名、路径或引用分类。
- Filter 引用 by Confidence or Evidence：只保留指定置信度或包含指定证据来源的引用；选择 All classifications 可清除该过滤。
- Clear 引用（Reference） Filter：清除搜索文本。
- Load More 引用：再加载一个 `pageSize`。
- 显示全部引用（Show All References）：显示所有过滤后的引用。
- Copy 引用 / Copy All 引用：复制单条或全部结果。
- Export 引用 as Text/JSON：导出过滤后的结果。
- Open 引用 List in Editor：在临时文本编辑器中打开列表。
- Expand/Collapse All 引用 Groups：展开或折叠分组。

源码行和部分分类会在节点可见时延迟加载，以降低大型工程开销。搜索和导出需要完整文本时会主动解析相关行。

文本导出首行记录结果数、分组、范围和证据过滤条件。JSON 使用 `c-insight.references`、版本 `1` 的导出结构，包含生成时间、活动过滤条件、结果总数和 `references` 数组；每条结果保留完整 classification/evidence，适合后续脚本处理。

引用搜索文本和当前已显示数量与范围过滤相同：不写入工作区配置，但启用工作区会话恢复（Workspace Session Restore）时会随工作区浏览快照恢复。

#### 3.3.6 引用（References）固定（Pin）

引用有独立固定状态。固定后：

- 光标移动不会替换当前引用。
- 查找所有引用（Find All References）或显式刷新（Refresh）仍可替换结果。
- 搜索、分组、范围过滤、分页、导出和代码预览（Code Preview）仍可使用。

<a id="view-callers"></a>

<a id="44-调用者callers"></a>

### 3.4 调用者（Callers）

想从左向右追踪调用链时，在标题栏选择“切换调用者布局”，改用[横向分叉树](#horizontal-call-tree)。

#### 3.4.1 根节点与准确调用位置

调用者列出所选符号的使用位置。例如，`int value = target();` 写在函数 `run` 内时，`target` 的调用者是 `run`，不是局部变量 `value`；静态局部变量也按所属函数归类。全局回调表 `ops = { .fn = target }` 中的引用则归到 `ops`。

查询局部变量或形参时，首行“所属函数 · 定义”定位到变量或形参本身，展开该行可继续查看谁调用了所属函数。其后逐行列出实际使用点。没有使用点时仍可展开定义行。定义行不计入使用次数、节点预算和调用关系导出。

clangd 优先使用传入调用（Incoming Calls）。没有原生根节点时，C Insight 验证局部声明和所属函数，再按引用（References）定位使用点。Microsoft 模式默认从引用和文档符号（Document Symbols）推导归属，避免部分 cpptools 版本在原生传入调用中崩溃。

树的根节点优先定位到当前函数的实现。C Insight 只替换根节点的显示与预览位置，后续传入调用（Incoming Calls）仍使用提供程序原始调用层次（Call Hierarchy）项及其不透明 `data`，避免因修改查询身份导致展开失败。索引暂未提供实现时，根节点显示“声明回退”；找到实现后只更新根位置，不清空已经加载的子树、缓存或展开路径。调用者与被调用者使用同一个规范化根位置。

展开节点后，子节点最前面显示当前被展开函数的全部独立声明，随后把上游调用者的每一个调用位置（Call Site）按文件、行和列的源码顺序直接显示为一行。声明必须与已经识别出的函数实现位置不同；若定义（Definition）和声明（Declaration）提供程序（Provider）都返回同一个位置，C Insight 还会使用原始调用层次（Call Hierarchy）项的位置判断它是否只是定义。没有独立声明的函数不会生成一个伪装成声明的定义行。

例如 `report` 在 `add` 中调用两次、在 `main` 中调用三次时，展开 `report` 会先显示 `report` 的独立声明（若存在），再直接得到两个 `add` 和三个 `main` 调用点。不会再为 `add` 和 `main` 追加不可展开的定义叶节点。继续展开规范 `add` 调用点时，才会在这一层最前面显示 `add` 自身的独立声明，然后查询调用 `add` 的函数。声明和调用点均遵循单击预览、双击打开。

#### 3.4.2 宏使用位置与展开后函数

当所选宏可关联到可读取源码中的同名 `#define` 时，调用者默认进入宏使用模式。例如 `MY_PRINTF_2` 展开为 `printf` 时，根节点仍显示 `MY_PRINTF_2`，首层通过该宏自身的引用（References）生成，只显示源码中拼写为 `MY_PRINTF_2` 的准确使用位置；宏定义名本身会被排除，不会混入 `MY_PRINTF` 或直接 `printf` 的调用。光标位于实际宏使用处、`#define` 中的宏定义名或其他宏的替换文本中时，都可以按所选宏查询，也支持数值宏、表达式宏和没有函数调用层次根的宏。例如，在 `#define MY_PRINTF_2 MY_PRINTF` 的右侧查询 `MY_PRINTF`，会显示该行对它的直接引用，而不是间接拼写为 `MY_PRINTF_2` 的使用位置或所有 `printf` 调用。

已取得可调用文档符号的宏使用位置会显示其外层函数；同一函数中的多个使用点分别显示，规范节点可继续展开该函数的调用者。其他位置保留为可导航的“宏引用”：它可能处于函数之外、来源文件尚未打开，或者提供程序未能解析所属函数，因此不会一律误称为“可调用符号之外”。clangd 模式不会仅为了这些标签而批量打开引用文件、构建 AST；打开相应源码并刷新后，如果提供程序能够返回函数符号，该位置可以显示为所属函数。单个文件的符号查询失败不会再使整个宏查询报错，原始准确引用仍然保留；取消操作仍会正常取消。宏识别复用光标查询已有的定义请求，避免对每个非函数符号重复查询定义。结果范围仍受活动编译配置、索引和提供程序引用覆盖范围限制；未激活的条件预处理分支或确实未使用的宏可能合理地没有结果。

clangd 模式也支持悬停信息明确识别、仅通过编译参数 `-D` 注入的宏：调用者保留宏自身名称并列出准确引用，包括条件指令 `#if` 中的使用。没有可读取的源码定义时，根锚定当前使用位置，该位置仍包含在子结果中。上下文折叠或隐藏时也能自动跟随；宏识别与上下文共享至多一次按需悬停请求。编译宏的定义位置与工作区符号索引可能缺失或不准确，详见[编译参数宏验证](../validation/command-line-macros.zh-CN.md)。

宏使用根出现时，调用者标题栏和宏根节点右键菜单会显示**查询宏展开后函数的调用者（Show Expanded Function Callers）**。已有可调用目标时，会复用分析提供程序（Provider）原始调用层次根（Call Hierarchy Root，例如 `printf`）；否则 C Insight 只在用户执行该命令时按源码顺序检查最多 16 个实际使用位置，并按需同步这些候选文档，以解析一个可调用目标。执行后只替换调用者树；被调用者、关系图和当前宏定义/引用结果不随之改变。刷新（Refresh）或重新执行显示传入调用（Show Incoming Calls）会恢复默认的宏使用结果。数值宏等没有可解析函数目标时，原宏使用结果保持不变并显示提示；只供宏引用展示的合成根不会进入被调用者查询。

#### 3.4.3 成员访问链与变量分类

默认情况下，字段（Field）或属性（Property）的调用者直接显示分析提供程序（Provider）返回的完整原始结果，不区分变量实例。clangd 完成调用层次准备后直接查询传入调用，省去成员访问链解析、根变量引用和候选源码分类开销。

将 `cInsight.callHierarchy.classifyMemberCallers` 设为 `true` 后，当光标位于 `st->codecpar`、`st->codecpar->sample_rate`、`(st)->codecpar` 或 `object.member` 这类以简单变量为根的访问链时，调用者会追踪根变量的声明并保留完整成员路径。提供程序返回的全部语义访问仍继续显示：根变量和完整路径均匹配的结果位于“当前变量（Selected variable）”分组；能够确认来自其他变量或其他成员路径的结果位于“其他变量或成员路径（Other variables or member paths）”分组；函数返回值、数组基表达式、强制转换、别名和其他无法可靠判断的表达式位于最后的“无法确定变量实例（Variable instance could not be determined）”分组。三个分组之间有明确的状态分隔行。

开启分类后，候选文件未在编辑器中打开时，C Insight 直接读取源码，不通过 VS Code 打开文档，因此不会为成员实例分类额外触发 clangd 的 `didOpen`、AST、预编译头（preamble）、诊断和语义着色。分类复用根变量的一次引用（References）查询；只有该查询不可用时，才对最多 16 个候选使用定义（Definition）回退。该行为仍是保守的直接访问分类，不执行别名或指针指向分析。例如 `alias = st; alias->codecpar` 会保留在无法确认分组，而不会被推断为 `st` 的访问。调用关系图（Call Relationship Graph）的边状态、关系图会话恢复以及 Text/JSON/Mermaid 导出仅在开启配置时保留同一分类。Microsoft 模式下，如果 cpptools 没有为字段返回调用层次（Call Hierarchy）根，C Insight 始终从定义构造“基于引用的成员（References-based member）”根并使用安全的基于引用路径；配置关闭时显示这条回退得到的未分类完整结果，开启时再应用三组分类。

#### 3.4.4 懒加载与结果标签

默认情况下，新调用者根会自动展开一层，因此调用者视图可见时会直接显示第一层调用点。只有当前可见的调用方向会自动查询；被调用者视图隐藏时不会因为调用者展开而附带查询被调用者。将 `cInsight.callHierarchy.defaultDepth` 设为 `0` 可恢复为只显示折叠根节点。

同一语义调用者只有源码位置最早的调用点带展开箭头，用于懒加载该函数的上一层调用者，其余同名调用点是可预览、可打开但不继续查询的叶节点。这样既保留所有调用证据，也不会因为同一个函数内有多处调用而重复执行下一层语义查询。若提供程序没有返回调用位置范围，C Insight 会保留一个标记为“调用位置不可用”的定义位置回退节点。

可能出现的标签：- `direct recursion`：直接递归。
- `indirect recursion`：当前展开路径中形成间接递归。
- `duplicate`：同一函数已在树的其他位置出现。
- `No callers found`：在可靠条件下确认没有结果。
- `No callers found yet — results may be incomplete`：工程或索引条件受限。

#### 3.4.5 Microsoft 引用回退与证据

Microsoft 引用回退结果会显示“基于引用（References-based）”提示。它属于近似结果：普通直接调用通常可以识别，但宏展开、函数指针以及提供程序（Provider）未返回的引用可能缺失。可将 `cInsight.microsoft.callersMode` 改为 `native` 使用 cpptools 原生传入调用（已知对部分跨文件符号存在崩溃风险），或设为 `disabled` 禁用。因此该模式查询为空时不会把提供程序没有提供足够证据误报成“确认没有调用者”：

- 引用查询没有返回调用证据时，提示未找到调用者，查询结果可能不完整。
- 引用已返回位置，但无法映射到外层函数时，显示找到的引用数量，并提示无法识别所属调用函数。请检查提供程序返回的文档符号、范围和类型。

在 **工程诊断（Project Diagnostics）→ Microsoft C/C++ 语言服务（cpptools）→ 调用者统计（已加载节点）** 中，可查看已查询节点、引用、已映射和未映射的引用及调用者函数数量。文本和 JSON 报告包含同一组数据。刷新或修改调用层次（Call Hierarchy）配置使缓存失效时，统计清零。cpptools 将 C 函数以扁平 `Interface` 类型返回时，仅当符号名具有函数参数列表且其完整源码范围包含引用位置时，才将其识别为外层调用函数。

<a id="view-callees"></a>

<a id="45-被调用者callees"></a>

### 3.5 被调用者（Callees）

标题栏的“切换被调用者布局”可独立切换到[横向分叉树](#horizontal-call-tree)。

#### 3.5.1 传出调用与源码定位

被调用者展示当前函数中能定位的直接调用和显式函数引用，包括 `target()`、`cb = target`、`cb = &target`、`.fn = target` 和 `install(target)`。最后一种写法中，`install` 和 `target` 分别占一行。出现函数名不代表该函数一定会运行。

每个位置单独占一行，按源码顺序排列。单击在代码预览（Code Preview）中查看该位置，双击在编辑器打开。同一目标只有最早的位置可以继续展开。

被调用者视图可见时，新根同样默认自动展开一层并直接显示第一层调用点；调用者视图隐藏时不会附带查询调用者。显式执行显示传入调用（Show Incoming Calls）或显示传出调用（Show Outgoing Calls）时，仅自动展开命令对应的方向。

#### 3.5.2 间接调用的语法证据

显式函数指针或成员函数指针调用可能标记为 `possible indirect call`。clangd 无法解析的运行时目标不会被 C Insight 猜测或伪造。

展开被调用者节点时，C Insight 还会在对应函数体中查找明确的 `(*callback)(...)`、`(object.*handler)(...)` 和 `(pointer->*handler)(...)` 语法。如果 clangd 的传出调用没有包含该位置，则添加可导航的 `Unresolved indirect call` 节点，说明其为函数指针或成员函数指针以及 `syntax evidence`。该节点只证明“这里存在显式间接调用”，不会猜测运行时目标。

扫描会忽略注释、字符串和字符字面量，并限制为函数体前 2000 行；只有用户展开对应被调用者节点时才执行，不会在隐藏窗口或未展开节点上后台扫描。

#### 3.5.3 Microsoft 查询与诊断证据

Microsoft 模式先显示 cpptools 原生传出调用（Outgoing Calls）。手动展开节点、按深度展开或执行“显示传出调用”时，C Insight 会在可见的被调用者视图补查当前函数的显式引用。仅移动光标触发的默认展开保留原生结果。需要补查时可折叠后重新展开。

补查使用不超过 1 MiB 的源码文档，从当前函数中选取最多 16 个候选位置，最多同时等待 2 个请求，总等待时间为 500 毫秒。只有提供程序确认的函数才会加入列表；超过限制或查询失败时提示“函数引用补查不完整”。上下文计数、路径查找和关系图使用原生传出结果。

打开 **工程诊断（Project Diagnostics）→ Microsoft C/C++ 语言服务（cpptools）→ 被调用者统计（已加载节点）**，可以查看以下数据：

- 已查询节点（Queried nodes）：实际派发过原生传出调用的不同节点数，缓存命中不重复计数。
- 成功（Successful）、失败（Failed）、已取消（Cancelled）：各节点最近一次查询的结果分类。
- 空结果（Empty results）：成功返回但没有被调用者的节点数，与失败分开统计。
- 被调用者函数（Callee functions）：成功查询返回的被调用者数量总和。
- 平均耗时（Average duration）、最长耗时（Maximum duration）：这些节点查询的耗时统计。

同一证据也写入工程诊断文本/JSON 报告；调用层次（Call Hierarchy）缓存失效时清零。统计范围为当前缓存周期内已加载的节点。

<a id="view-supertypes"></a>

### 3.6 父类型（Supertypes）

父类型显示当前 C++ 类或结构体继承、实现的上级类型。将光标放在类型名称上，执行 **显示父类型（Show Supertypes）**，再按需展开父类型链。

该视图使用 clangd 类型层次协议；Microsoft 和内置索引模式暂不可用。它与子类型共用准备出的类型根，但两个方向分别按需加载。节点导航、搜索、限制、证据与导出见[类型层次通用操作](#type-hierarchy-tools)。

<a id="view-subtypes"></a>

### 3.7 子类型（Subtypes）

子类型显示继承当前 C++ 类型的派生类型。将光标放在类型名称上，执行 **显示子类型（Show Subtypes）**，再按需展开派生关系。

该视图使用 clangd 类型层次协议；Microsoft 和内置索引模式暂不可用。显式查询会为父类型和子类型准备同一个根，随后分别加载各方向；普通 C 代码通常没有可返回的继承关系。共性操作见[类型层次通用操作](#type-hierarchy-tools)。

<a id="view-includes"></a>

### 3.8 包含文件（Includes）

包含文件显示当前源码或头文件直接、间接包含的文件。

把当前编辑器置于 C/C++ 源文件或头文件，通过编辑器右键菜单或命令面板执行 **显示包含文件（Show Includes）** 或 **显示被包含关系（Show Included By）**。显示包含文件只更新包含文件，显示被包含关系只更新被包含关系；两个窗口可保留不同根文件和不同的已展开树。

两个窗口的标题栏都有常显查询按钮；尚未查询时，也可以直接单击窗口内的提示行。若当前活动编辑器不是本地 C/C++ 文件，命令会显示明确警告。

包含文件只在展开节点时读取文件，解析 `#include "..."` 和 `#include <...>`。解析顺序综合当前文件目录、`compile_commands.json` 中的 `-iquote`、`-I`、`-isystem`、工作区根目录及常见系统目录。无法解析的 include 仍以 `unresolved` 显示，并在悬停中说明搜索失败。

节点导航、搜索、过滤标记及导出见[包含层次通用操作](#include-hierarchy-tools)。

<a id="view-included-by"></a>

### 3.9 被包含关系（Included By）

被包含关系显示工作区内直接、间接包含当前文件的文件。执行 **显示被包含关系（Show Included By）**，不会替换包含文件视图的根。

被包含关系需要反向查找，因此首次展开时才扫描工作区 C/C++ 文件并建立内存索引；仅打开或折叠窗口、未执行查询时不会扫描。索引建立后，文件创建、修改和删除会增量更新；编译数据库或相关配置变化会使结果已过期（stale）。

已打开文件的连续编辑会合并到 500 ms 的检查窗口。C Insight 比较该文件的 `#include` 指令指纹；普通函数体或注释修改不会更新 Include 缓存、反向索引或树状态，只有新增、删除、移动或修改 `#include` 时才执行对应增量更新。尚未建立任何相关缓存或反向索引时，输入不会为此功能启动后台扫描。

首次扫描会显示可取消的通知进度，包含已处理文件数和总文件数。取消后不会把部分扫描结果当作完整索引；下次展开会重新建立。扫描完成后，后续展开复用索引，不再显示进度。如果发现的文件数超过 `workspaceFileLimit`，C Insight 会警告被包含关系结果可能不完整。

反向索引先在隔离的临时数据中构建，完整扫描结束后才一次性发布。扫描期间发生的源码创建、修改或删除会在发布前补入；若编译数据库、include 配置或分析状态使索引失效，旧扫描会被取消且不能覆盖新结果。因此窗口不会使用半成品或已经过期的被包含关系索引。

节点操作与解析边界见[包含层次通用操作](#include-hierarchy-tools)。

<a id="view-history"></a>

<a id="48-导航历史navigation-history"></a>

### 3.10 导航历史（Navigation History）

导航历史记录当前 VS Code 会话中的显式导航：

- 定义（Definition）
- 声明（Declaration）
- 引用（Reference）
- 调用者（Caller）
- 被调用者（Callee）
- 在代码预览（Code Preview）内单击符号继续查看定义

普通编辑器光标跟随不会写入历史，避免快速移动光标产生大量无意义记录。连续相同位置、模式和来源的记录默认合并。

历史按时间倒序显示，最新记录位于顶部。当前共享历史游标会标记为 `current`。

- 单击记录：在代码预览中重新预览，不会再次写入历史。
- 双击记录：在主编辑器中打开同一位置，并保留该记录为当前历史游标。
- 右键选择打开位置（Open Location）：在主编辑器中打开。
- Filter 导航历史：按定义、声明、引用、调用者、被调用者或代码预览来源过滤；启用会话恢复时保存该过滤条件。
- Clear 导航历史：清空当前工作区已加载的历史。

代码预览的 Back/Forward 使用同一历史游标。从旧记录返回后执行新的显式导航，会丢弃原有的 Forward 分支，形成新的导航路径。

默认启用 `cInsight.session.persistNavigationHistory` 时，历史记录、当前游标和过滤条件会写入工作区浏览快照，并在重新打开同一工作区后恢复。关闭该配置后，导航历史只保留在当前扩展运行期。需要作为长期工程资料独立保存的位置仍建议加入书签（Bookmarks）。

<a id="view-bookmarks"></a>

<a id="49-书签bookmarks"></a>

### 3.11 书签（Bookmarks）

#### 3.11.1 保存与操作

书签用于长期保存重要符号或源码位置，并按工作区持久化。关闭并重新打开 VS Code 后，当前工作区的书签仍会恢复。

添加方式：

- 单击书签标题栏的 Bookmark Current Symbol，保存活动编辑器光标下的符号。
- 在引用（References）、调用者（Callers）、被调用者（Callees）、文档符号（Document Symbols）、导航历史（Navigation History）等位置节点上右键，选择 Add Bookmark。

添加时会读取目标位置的真实标识符。相同文件和起始位置已经存在书签时，不会重复创建，而是更新已有记录。新书签默认进入 `General` 分组。

书签操作：

- 单击：在代码预览（Code Preview）中预览，并进入导航历史。
- 双击：在主编辑器中打开同一书签位置。
- 右键打开位置（Open Location）：在主编辑器中打开。
- Rename Bookmark：只修改显示名称，不修改用于重定位的原始符号。
- Change Bookmark Group：移动到已有分组，或创建新分组。
- Delete Bookmark：确认后删除。
- 刷新（Refresh）书签：重新检查并尝试定位全部书签。
- Filter 书签：按名称、分组、文件路径或原始符号筛选；Clear Bookmark Filter 恢复全部结果。
- Sort 书签：按名称、文件路径、源码位置、创建时间或最近更新时间排序。排序方式按工作区保存。

#### 3.11.2 导入、导出和分组管理

Export 书签（Bookmarks）将全部书签保存为带格式名和版本号的 JSON。分组节点右键选择 Export 书签时只导出该分组。

Import 书签校验 JSON 格式后提供两种方式：

- Append and Update：保留当前数据；文件和起始位置相同的记录更新已有书签。
- Replace All：确认后删除当前全部书签，再载入文件。

导入文件内部的重复位置只保留最后一项，并在结果消息中报告。目标文件不存在的书签会保留但标记为已过期（stale）。格式不支持、字段错误或 JSON 损坏时不会修改现有书签。

分组节点右键操作：

- Rename or Merge Bookmark Group：输入新名称；名称已存在时合并两个分组。
- Export 书签：仅导出该分组。
- Delete Bookmark Group：确认后删除分组及其全部书签。

源码修改后，相关书签会立即显示 `stale`。停止编辑约 500 ms 后，C Insight 使用添加书签时保存的标识符，在原位置附近寻找最近的完整单词：

- 找到后更新位置并清除已过期。
- 找不到、文件无法读取或书签没有有效标识符时，保留原位置和已过期。

书签按保存的标识符进行文本重定位；存在多个同名符号时，选择距离旧位置最近的一个。

<a id="view-symbol-search"></a>

<a id="410-符号搜索symbol-search"></a>

### 3.12 符号搜索（Symbol Search）

符号搜索用于在整个工作区查找当前分析引擎已索引的函数、变量、类型、方法、枚举、宏等符号。搜索输入框永久保留在窗口顶部，结果在下方独立滚动，因此浏览长结果列表时无需滚回底部或顶部重新输入。直接输入文字，或单击标题栏搜索（Search）按钮聚焦已有输入框；内容会以防抖方式发送工作区符号（Workspace Symbols）请求，较旧的请求不会覆盖较新的结果。

查询和结果始终保留在符号搜索视图：

- 单击结果：以定义（Definition）模式在代码预览（Code Preview）中预览，并写入导航历史（Navigation History）。
- 双击结果：在主编辑器中打开同一符号位置。
- 右键打开位置（Open Location）：在主编辑器打开。
- 右键选择添加书签（Add Bookmark）：保存到书签（Bookmarks）。
- Filter Workspace Symbol Types：选择需要显示的符号类型。它不写入工作区配置，但启用工作区会话恢复（Workspace Session Restore）时会随浏览快照恢复。
- Group 工作区符号（Workspace Symbols）：按 Symbol Type、File、Directory 分组或不分组。
- 刷新（Refresh）：重新执行上一次查询。
- Clear：清空查询和结果。

结果完整性取决于当前分析引擎的工作区索引。索引或工程配置异常只通过统一状态栏提示，不会在符号搜索内重复显示可靠性警告。

<a id="view-document-symbols"></a>

<a id="411-文档符号document-symbols"></a>

### 3.13 文档符号（Document Symbols）

输入过滤词时，输入焦点留在搜索框，列表自动选中当前排序中第一个可打开的直接匹配符号；仅为保留层级而显示的父节点不会被误选。直接按 Enter 打开候选，按向下键进入列表后可继续选择；再次修改过滤词时重新选首项。不改变匹配算法或排序，不自动预览或请求引擎。无匹配时 Enter 不打开旧结果；中文输入法组合期间的 Enter 只确认输入。

文档符号（Document Symbols）按函数、方法、变量、字段、结构体、类、枚举、命名空间等符号类型显示不同的 VS Code 主题图标；图标颜色随当前颜色主题自动变化。

文档符号显示当前分析引擎返回的活动文件符号：

- 函数
- 方法
- 类型
- 变量
- 其他提供程序（Provider）返回的符号

支持提供程序（Provider）返回的层级结构。单击符号名称会以定义（Definition）模式更新代码预览；双击在主编辑器中打开并定位。具有子项的节点仍可通过展开箭头展开。切换活动文件会立即重新查询；连续修改当前文件时会重置 800 ms 防抖，并且只在文档符号视图可见时于输入停稳后查询一次。

顶部常驻搜索框与工程文件使用相同的输入样式。输入后，在当前文档已加载的全部符号中按名称实时、不区分大小写地匹配连续子串；包括尚未展开的类、结构体等成员。结果保留匹配符号及其父级上下文，不会为了筛选请求语义引擎或加载其他文件。输入非空时显示“×”，点击后清空；`Ctrl+F`/`Cmd+F` 聚焦搜索框，`Escape` 清空但不隐藏，没有命中时显示“没有匹配符号”。

筛选中的箭头、左右方向键和全部折叠只调整当前匹配结果，清空后恢复正常树的展开记录。单击预览保留搜索；未锁定时，双击、Enter 或右键“打开位置”成功进入编辑器后自动清空，重复打开同一符号也适用。打开失败不清空，迟到的打开结果不能覆盖后来输入的新搜索词。

过滤框与工程文件采用相同的焦点和跟随规则：焦点在本视图的搜索框、列表或右键菜单中时，不自动清空或滚动；排序选择器打开期间也暂停自动动作。焦点离开后，开启中心跟随时仅在筛选隐藏当前中心符号的情况下清空，否则保留搜索词，并尽量将目标居中显示。普通数据更新不会直接清空搜索；隐藏视图保留搜索状态，再次显示后按相同跟随规则处理，不因此增加后台语义查询。搜索范围仍仅为当前文档的符号名称，不扩展为工程文件的文件名/路径搜索。

标题栏从左到右提供锁定/解锁、排序和刷新图标。锁定暂停本视图的自动清空、滚动和祖先展开定位，不冻结活动文件的符号数据，也不停止中心高亮；切换文件仍按可见性规则更新。手动搜索、清空、展开、排序和单/双击均可继续使用。解锁后，在焦点离开本视图时按上述规则跟随当前中心符号。默认未锁定，锁定状态只在当前扩展宿主运行期保留，与工程文件、上下文、引用和调用树的锁定/固定相互独立，不改写中心跟随配置。

组合栏目展开时可以自由上下滚动，不会在浏览途中拉回高亮行；缩回或列表高度缩小时，若已跟随的高亮行在可见区域外，尺寸稳定后会平滑居中，包括展开期间已滚远的情况，多次展开／滚动／缩回均适用。高亮行仍可见则不滚动。锁定、关闭中心跟随或焦点仍在视图内时暂停自动定位。滚轮、搜索、锁定及显式导航会停止进行中的居中动画；启用系统或 VS Code 的减少动态效果时改为直接定位。此修正只调整当前显示实例的滚动，不清空筛选、展开祖先或查询语义引擎。

排序菜单提供源码位置（默认）、符号名称和符号类型，对应 `cInsight.documentSymbols.sortBy` 的 `"position"`、`"name"`、`"type"`。只在同一父节点下升序排列，保留类、结构体及成员层级；名称采用不区分大小写的自然排序，例如 `item2` 位于 `item10` 前，类型相同时再按名称和位置排列。排序复用已加载节点，保留稳定标识、展开记录和筛选文字，不重新查询分析引擎。菜单选择写入当前工作区设置；没有工作区时写入用户设置。

默认启用的 `cInsight.documentSymbols.followEditorCenter` 会观察活动编辑器的可见区域，并在文档符号中高亮包含可见区域中心行的最深层符号。命中节点追加“编辑器中心”说明；允许自动跟随时，树会在不抢占编辑器焦点、不改变用户选择的情况下显示该节点，嵌套节点的祖先会按需展开。滚动事件经过短防抖后只匹配已经加载的符号范围，不会重复请求 clangd 或 Microsoft C/C++ language service (cpptools)，文档符号视图隐藏时也不执行该匹配。关闭配置会立即移除标记并停止自动定位；未锁定时显式打开结果仍会清空搜索，但不为清空而滚动或展开祖先。若提供程序只返回不带完整范围的平铺符号信息，只有其报告范围覆盖中心行时才能命中。

<a id="view-project-files"></a>

<a id="417-工程文件project-files"></a>

### 3.14 工程文件（Project Files）

双击、Enter 或右键“打开位置”默认使用普通编辑器标签页，后续打开其他文件不会替换该标签。`cInsight.projectFiles.persistentOpen` 为资源级布尔配置，默认 `true`；设为 `false` 后允许预览标签页，实际是否预览仍遵循 VS Code 的编辑器设置。下一次打开生效，按目标文件所在文件夹读取，不改变已打开标签、全局编辑器设置或其他 C Insight 视图。图片等非文本资源也遵循该策略；单击策略不变，不打开编辑器标签页。

输入过滤词时，搜索框保持焦点，列表自动选中当前排序中的第一个可打开结果；可继续输入或直接按 Enter 打开。向下键进入列表后可手动选择其他结果，再修改输入则重新选首项。无匹配时不打开旧结果，中文输入法确认不触发导航；过滤和候选选择不扫描工程或自动加载预览。清空、锁定及成功打开后的跟随规则不变。

工程文件以平铺列表显示当前工作区的全部类型文件，包括源码、头文件、脚本、文档和资源，而不仅是已经打开的文件。它默认位于文档符号附近并保持折叠；展开窗口才首次枚举文件，也可以在 C Insight 容器的视图菜单中启用。窗口可以拖动到底部面板或其他视图组。

文件枚举遵循各文件夹有效的 `files.exclude`，始终排除 `.git` 元数据，不额外套用 `.gitignore`、`search.exclude` 或 `cInsight.exclude`。因此，Git 忽略的文件、构建目录或依赖目录仍可能出现；需要隐藏时应设置当前工作区的 `files.exclude`。多根工作区合并展示，文件名后附根目录和相对目录，悬停可查看完整路径。

默认按文件名自然升序排列，例如 `file2.c` 在 `file10.c` 前面。标题栏的排序图标可以切换为相对路径或文件类型升序，同名文件按路径稳定排序。排序保存到工作区配置，切换排序不重新枚举文件，不读取文件修改时间。

顶部搜索框始终可见，不随列表滚动。输入会在已加载清单内实时、不区分大小写地匹配文件名和相对路径，按普通子串处理，不是正则或字符跳跃式模糊匹配。输入非空时右侧显示“×”；点击后恢复完整的已加载清单，焦点留在搜索框。手动输入或清空后列表回到顶部；没有结果时显示“没有匹配文件”。`Ctrl+F`/`Cmd+F` 聚焦搜索框，`Escape` 清空而不隐藏。手动排序、刷新不会主动清空输入；其他自动处理遵循下述焦点与锁定规则。

当前活动编辑器的文件名称会高亮并追加“当前文件”。图片等资源编辑器也可对应到文件；文本比较编辑器采用修改侧文件。单击其他文件仅预览，不改变活动文件高亮。高亮和自动定位相互独立，规则如下：

| 状态或动作 | 筛选文字 | 自动滚动 |
| --- | --- | --- |
| 未锁定，单击或空格预览 | 保留 | 不因预览跳动 |
| 未锁定，双击、Enter 或右键成功打开文件 | 清空 | 跟随配置开启时尽量居中显示打开文件 |
| 焦点在搜索框、列表或其菜单中 | 保留 | 暂停，避免打断搜索和浏览 |
| 未锁定，焦点离开工程文件 | 当前文件被筛选隐藏时才清空 | 跟随配置开启时尽量居中显示当前文件 |
| 已锁定 | 不自动清空 | 不自动定位，但当前文件高亮继续更新 |

自动清空或定位不抢焦点、不改变用户列表选择，也不会把焦点拉回搜索框。打开失败不清空；迟到打开结果不能清掉后来输入的新查询。若当前文件被 `files.exclude` 排除、不属于工作区或没有进入已加载清单，不为了定位清空输入。整个 VS Code 窗口失焦或视图隐藏时暂缓自动动作，恢复后依据最新状态处理。

自动定位会把高亮文件行放到列表可视区域的中部，包括筛选后双击打开和切换编辑器标签页。文件靠近列表首尾或列表不足一屏时，以正常滚动范围为限，不增加空白行来强制居中。同一文件已在可见范围内时，重复状态更新不会反复拉回位置；重新离开工程文件视图、解除锁定或显式打开时可以重新定位。

标题栏独立的锁定/解锁按钮使用固定与取消固定图标，并保持同一位置。它只影响工程文件的自动清空和滚动，不改变其他窗口的固定状态、不修改跟随配置，也不停止文件清单同步。锁定后仍可手动清空、筛选、滚动、排序、刷新和打开文件。默认未锁定，锁定状态仅在当前运行期保留。解锁时若焦点在工程文件外则同步一次，在窗口内则等待离焦。关闭 `followActiveEditor` 会移除高亮并停止自动定位，但未锁定时显式打开成功后仍会自动清空筛选。

- 单击文本文件或按空格：从首行开始在代码预览中显示。
- 双击、Enter 或右键打开位置：从首行在主编辑器打开，沿用已有延迟跟随和原生导航历史规则。
- 图片、二进制或大于 10 MiB 的文件：单击保留当前文本预览并提示双击打开；双击通过 VS Code 默认资源编辑器打开，不强制作为文本加载。
- 刷新图标：重新枚举当前工作区文件，保留搜索文字和排序方式。

与文档符号相同，工程文件允许在展开期间自由滚动；栏目缩回或列表高度缩小时，若已跟随的高亮文件不在可见区域，尺寸稳定后平滑居中，连续多轮操作均适用；仍可见则保持滚动位置。修正遵守跟随、锁定和焦点规则，滚轮可打断动画，减少动态效果时直接定位。只使用当前显示实例的已有文件清单，不清空搜索、重扫工程或影响其他显示实例。

创建、删除、重命名事件按 500 ms 合并重新枚举；普通文本编辑不重扫。窗口隐藏时取消枚举并暂停文件监听，再次显示时重新核对清单。文件枚举、排序、过滤和活动标记不请求 clangd 或 Microsoft 服务，也不读取文件内容；显式预览仍可使用现有语义着色。受 VS Code 文件监听排除、远程文件系统或外部批量操作影响时，可使用刷新图标重新核对。

默认最多加载 50000 个文件。触及上限时，状态行提示列表和搜索可能不完整；提高上限后重新加载。清单和搜索文字只在当前视图运行期使用，不加入工作区会话快照。没有打开文件夹时显示引导提示。

<a id="view-diagnostics"></a>

<a id="412-工程诊断project-diagnostics"></a>

### 3.15 工程诊断（Project Diagnostics）

#### 3.15.1 内容与操作

工程诊断用于排查“为什么导航结果不准确或不可用”，显示：

- 当前分析引擎及其生命周期状态
- clangd 模式下的可执行文件、版本、后台索引（Background Index）状态和进度
- 内置索引（Built-in Index）模式下的建立进度、耗时、文件编码、跳过原因和缓存位置
- Microsoft 模式下的扩展、`C_Cpp.intelliSenseEngine` 有效值、提供程序状态及已知冲突。状态包括已确认（`verified`）、存在冲突（`ambiguous`）、已禁用（`disabled`）和不可用（`unavailable`）
- `compile_commands.json` 路径、来源和条目数
- 当前文件的编译命令
- 当前文件的编译工作目录
- 编译器、显式语言和 `-std` 标准
- `-I`、`-isystem` 和 `-iquote` 包含路径
- `-D` 宏、`-include` 强制包含和 `@response` 文件
- 语言诊断（Language diagnostics）的错误、警告数量及来源
- 缺失头文件数量
- 当前文件的具体诊断

根据引擎和工程状态，标题栏及更多操作菜单提供以下命令：

- 刷新工程诊断（Refresh Project Diagnostics）
- 显示 clangd 日志（Show clangd Log）
- 选择编译数据库（Select Compilation Database）
- 重启 clangd（Restart clangd），或更新内置索引（Update Built-in Index）、强制重建内置索引（Force Rebuild Built-in Index）
- 复制工程诊断报告（Copy Project Diagnostics Report）
- 将工程诊断导出为 JSON（Export Project Diagnostics as JSON）

命令面板还可执行 **将工程诊断导出为文本（Export Project Diagnostics as Text）**。报告包含引擎状态、索引信息、编译数据库、当前文件命令拆解、回退配置和诊断。JSON 格式包含 `schemaVersion`，适合脚本处理；文本格式适合直接粘贴。

对于源文件，`compile_commands.json` 中路径完全匹配的条目标记为 `direct`。头文件通常没有独立条目，clangd 会根据其内部 HeaderIncluderCache 等信息推断命令；C Insight 会优先查找同目录同名源文件，再选择同目录源文件作为 `inferred-candidate`。候选项用于诊断 Include 路径和宏；clangd 实际选择的头文件命令未通过 LSP 暴露。没有直接条目或候选条目时标记为 `fallback`；clangd 模式显示 `cInsight.fallbackFlags`，Microsoft 模式说明当前文件使用 `C_Cpp.default.*` 或 `c_cpp_properties.json` 基础配置。

Microsoft 模式要求 `C_Cpp.intelliSenseEngine` 的当前资源有效值为 `default`。值为 `disabled` 或 `Tag Parser` 时拒绝进入 ready；发现已激活的 LLVM clangd 等已知竞争提供程序时标记为 `ambiguous` 并拒绝语义查询。`verified` 只表示未发现已知冲突，因为 VS Code 公共命令仍不返回每条结果的提供程序身份。

VS Code 可能在一次源码修改中连续发布多批诊断。工程诊断会把这类事件合并到 500 ms 的刷新窗口内，避免输入期间反复重建整棵诊断树；手动刷新、活动文件切换和引擎状态变化仍按原有逻辑生效。

工程诊断中的具体错误/警告单击时在代码预览中显示对应范围，双击时在编辑器中打开。编译数据库路径和头文件候选源文件也可以单击打开。缺少编译数据库时提供选择入口；回退参数（Fallback flags）可直接打开相应设置。clangd 索引分组和标题栏统一提供重启 clangd；内置索引提供更新索引及强制重建，其中强制重建也可从标题栏更多菜单执行。诊断刷新只更新展示，不触发索引维护。

命令面板还提供 **Use Automatic Compilation Database Detection**，用于清除手动选择并恢复自动发现。

#### 3.15.2 编译数据库自动发现顺序

当 `cInsight.compileCommandsDir` 为空时：

1. 工作区根目录。
2. `build`。
3. `Build`。
4. `out`。
5. `out/build`。
6. `cmake-build-debug`。
7. `cmake-build-release`。
8. `_build`。
9. 工作区内其他 `compile_commands.json` 候选。

选中的目录会通过 `--compile-commands-dir` 传给 clangd。C Insight 将工作区内连续的编译数据库事件合并 750 毫秒，再比较活动路径和编译命令。仅保存源码、修改非活动库、更新时间戳、原样写回或调整 JSON 排版和对象键顺序，不会触发 clangd 重启提示。

#### 3.15.3 Microsoft 查询证据

在 **工程诊断 → Microsoft C/C++ 语言服务（cpptools）→ 引用与代码预览统计（References and Code Preview evidence）** 中可以区分以下阶段：

- `definition/declaration/references.queries`、`.locations`、`.empty`、`.failed`、`.cancelled`：提供程序查询及其原始结果。
- `references.postProcessing.completed`、`.outputLocations`、`.failed`：C Insight 排除定义/声明位置后的引用后处理；因此可以区分提供程序无结果与 C Insight 后处理失败。
- `semanticTokens.completed`、`.empty`、`.timeout`、`.failed`：代码预览语义令牌提供程序的结果。
- `semanticTokens.postProcessingFailed`：令牌已返回，但 C Insight 解码失败。
- `lexicalFallback`：语义令牌为空、超时或失败后，预览已改用词法着色。

这些值是当前扩展宿主进程中的累计运行证据，也包含在工程诊断的文本/JSON 报告 `runtime.counters` 中；它们不是工作区静态索引总量。

<a id="layouts"></a>

<a id="view-text-search"></a>

### 3.16 搜索与替换（Search & Replace）

通过“C Insight：打开视图…”选择“搜索与替换”，或执行“C Insight：搜索文本…”。此视图搜索所有文本文件，不依赖 clangd 或微软 C/C++ 分析引擎，也可以加入组合视图，角色名为 `textSearch`。原生编辑器中的 Ctrl+F/H 保持不变；焦点在本视图时，Ctrl+F 聚焦搜索框，Ctrl+H 打开替换区域。

默认界面保留搜索框、`Aa`（区分大小写，Match case）、`ab`（整词，Whole word）、`.*`（正则，Regular expression）、搜索范围及前后匹配导航。点击搜索图标或按 Enter 执行，取消按钮仅在搜索期间出现。文件筛选（File filters）和搜索详情（Search details）默认折叠：前者包含包含／排除文件及忽略规则，后者显示已扫描、跳过、超时与勾选统计。已设置的筛选在收起后仍生效，并通过条件摘要和数量标记提示；点击摘要可展开修改。错误、过期及部分结果警告不折叠。

搜索范围、前后匹配导航和文件筛选入口位于搜索框上方，筛选摘要及展开的筛选条件也显示在上方。展开替换时，替换输入紧接搜索框下方。

文件筛选和搜索详情的展开状态由每个独立／组合显示实例分别保存，仅在本次扩展会话中恢复，重新加载窗口后恢复默认折叠。展开／收起不重跑搜索、不清空查询或筛选，也不影响已有差异预览。替换入口在搜索框左侧，默认收起；结果复选框随替换区域显示，收起时保留勾选，重新展开继续使用。替换模式与查询、结果和勾选仍在多个显示实例之间同步。

独立及组合栏目默认显示前 200 个匹配，文件标题不占匹配名额；摘要显示匹配数，受显示上限限制时显示“已显示／全部匹配”。列表外勾选数量可在搜索详情查看，替换展开时还会在状态区单独提示。显示上限不截断后台结果，也不改变文件复选框、全部替换及勾选替换的作用范围。结果区上方保留一个“打开结果窗口”按钮，少于 200 条时也可打开；命令面板入口为“C Insight：打开结果窗口”。

结果大窗口（Search Results Window）在编辑器区域展示一次查询的只读快照：单击预览，双击或 Enter 打开源文件，文件分组可独立折叠，不提供替换控件。查询尚未完成时继续接收这一轮结果；完成或取消后固定，新查询不会覆盖旧窗口。同一轮再次打开会聚焦原窗口，不同轮可同时保留，各自滚动和选择互不影响。源文件变化后标记过期，导航前再次核对内容，不跳到已改变的错误位置。全部当前查询呈现（含其大窗口）隐藏后取消扫描；旧查询窗口不维持新查询扫描。关闭窗口释放其结果引用，不跨重启恢复。

输入查询后按 Enter 或点击“搜索”；Shift+Enter 可输入换行。输入字符、移动编辑器光标或修改源文件都不会自动启动搜索。范围包括当前文件、打开的文本文件、指定文件夹和整个工作区；多根工作区可扫描所有根目录，也可用“文件夹…”选择一个根或子目录。没有工作区时使用当前文件。结果按文件分组，显示行列号、源码片段及匹配高亮；单击在代码预览中显示，双击或 Enter 打开编辑器，搜索词保留。上下箭头浏览前后匹配，复选框选择替换目标；列表按可见区域虚拟渲染，滚动浏览本栏的匹配，完整查询可在大窗口中浏览。

支持区分大小写、整词和正则表达式，匹配规则采用 VS Code 原生工作区搜索的后端约定。粘贴换行或 Shift+Enter 可输入跨行文本；正则按表达式内容判断是否跨行，不通过独立“多行”选项使 `.` 自动匹配换行。磁盘和未保存文档使用同一匹配后端。“包含／排除文件”接受逗号分隔的 glob，例如 `**/*.{c,h}, **/*.cpp`；裸文件名匹配任意层级，`./` 限定根目录。遵守 `.gitignore`、`.ignore`、`.rgignore`、`files.exclude` 和 `search.exclude`；与原生搜索一样，显式包含 glob 可以覆盖忽略文件规则，排除 glob 优先。`search.useParentIgnoreFiles`、`search.useGlobalIgnoreFiles`、`search.followSymlinks` 和 `search.smartCase` 控制对应行为。编码使用 BOM 和 `files.encoding`，支持 UTF-8、UTF-16 和 GBK 等；无法可靠解码或读取失败的命中文件计入跳过数。

安装包自带原生搜索后端（ripgrep），直接读取原生匹配流；宿主核对命中文件的内容、UTF-16 位置和替换哈希，不重复全文匹配。WSL／SSH 下在对应扩展宿主执行，无须安装系统工具；原生程序不可用时显示错误，不改用不同匹配规则。匹配数量遵循 `search.maxResults`，默认 20000，`null` 不限数量；不再附加候选文件数、单文件大小或总结果正文的旧搜索上限。状态行显示匹配数、已扫描数和跳过数。取消或触及数量上限会保留并标明部分结果，不能直接批量替换。查询和结果仅保留在当前扩展会话内。

展开替换区域后填写替换文本，可选择保留大小写，并分别预览当前匹配、勾选匹配、某个文件或全部结果的替换。正则替换支持 `$1`、`$<name>`、`$&` 和 `$$` 等 JavaScript 替换语法。先生成只读差异预览，使用文件按钮切换预览；可回到结果更改勾选并重新预览。最后点击“确认替换…”并在对话框确认。每批最多 200 个文件，差异快照最多 64 MiB。替换通过 VS Code 工作区编辑完成，不自动保存，可使用原生撤销恢复。

未完成、取消、截断、有跳过文件或过期的查询不能批量替换。修改查询、替换文本或勾选项会使已有差异计划失效；应用前再次核对全部目标的内容和文档版本，冲突时不修改任何文件。只读目标和未受信任工作区禁止替换。源文件编辑只标记过期，不启动全工程扫描；替换后仅更新受影响文件并保留未替换的原匹配，替换文本中新产生的同词不加入该批剩余结果。

| 设置 | 类型 | 默认值 | 可用值 | 含义 |
| --- | --- | --- | --- | --- |
| `search.maxResults` | integer / null | `20000` | 正整数或 `null` | 原生搜索与 C Insight 共用的匹配数量上限；`null` 不限数量 |
| `cInsight.textSearch.inlineResultLimit` | integer | `200` | 正整数 | 独立／组合栏目显示的匹配数；不影响后台查询、大窗口或替换范围 |
| `cInsight.textSearch.maximumFiles` | integer | `50000` | 已弃用 | 不再生效，不限制候选文件数 |
| `cInsight.textSearch.maximumMatches` | integer | `10000` | 已弃用 | 不再生效，改用 `search.maxResults` |
| `cInsight.textSearch.maximumFileMegabytes` | integer | `10` | 已弃用 | 不再生效，不限制单文件搜索大小 |

## 4. 视图布局与组合

### 4.1 原生停靠与归组

自绘树只替换结果内容区域，外层标题栏、工具栏、视图容器和布局移动仍由 VS Code 管理。调用者（Callers）和被调用者（Callees）可以放在底部面板同一个 C Insight 标签内。鼠标拖放未命中目标时，在命令面板运行 **视图: 移动视图（View: Move View）**，选择要移动的视图，再选择已有的 C Insight 目标容器；不要选择新建面板，否则会得到独立标签。也可以使用 **视图: 移动焦点视图（View: Move Focused View）**，无需重置全部视图布局。

<a id="combined-views"></a>

<a id="418-组合视图combined-view"></a>

### 4.2 组合视图（Combined View）

#### 4.2.1 创建组合与选择功能

执行 **C Insight: 创建组合视图**，选择要放在一起的功能窗格。最多可以同时使用**组合视图 1、组合视图 2、组合视图 3、组合视图 4**，每个组合都是一个原生 VS Code 视图，可独立移动到下方、左侧或右侧；原来的独立栏目继续保留。

组合内可加入上下文、代码预览、引用、调用者、被调用者、父类型、子类型、包含文件、被包含关系、导航历史、书签、符号搜索、文档符号、工程文件和工程诊断。同一个功能可出现在不同组合中，在同一组合中只能加入一次；关系图继续在编辑器面板中打开。

#### 4.2.2 排列、尺寸与工具栏

组合总工具栏提供添加窗格、切换水平/垂直排列、切换悬停扩展及管理四个按钮。水平组合将总工具栏放在左侧竖排，快捷按钮在上、名称在下；垂直组合将其放在顶部横排，名称在左、按钮在右。组合外层不保留左右空白，工具栏和内容使用完整宽度，各自的内部边距保持不变。位置跟随组合的排列方向，而非 VS Code 的停靠位置；子窗格标题和 VS Code 原生标题栏保持原布局。名称过长时省略，悬停可查看全名；空间不足时按钮区域可滚动。管理菜单支持重命名、等分尺寸和删除；每个窗格的“…”菜单包含其功能操作、展开占比、扩展方向（Expansion Direction）、前移、后移和移除。窗格自己的箭头用于折叠/展开；拖动窗格之间的分隔条调整基础比例，选中分隔条后也可使用方向键调整。

#### 4.2.3 拖动排序

按住窗格标题文字拖动，可在同一组合中调整顺序：水平排列时左右拖动，垂直排列时上下拖动，按插入线提示放到目标前后；靠近滚动区域边缘会自动滚动。基础比例随窗格移动，折叠窗格也能排序并保留折叠状态。拖动期间冻结尺寸并暂停悬停扩展，结束后恢复基础比例，继续移动鼠标才重新触发悬停。Escape、窗口失焦、指针取消或在组合区域外松开会取消；外部修改顺序、比例或方向时也会取消。标题按钮仍执行原功能，分隔条仍用于调尺寸；“前移/后移”菜单保留供键盘操作。排序保存到原有用户级布局，不新增设置项，不支持跨组合拖动。

#### 4.2.4 悬停扩展与方向

未指定栏目展开占比时，目标窗格的期望尺寸按两倍基础权重计算，实际增长受可借空间和最小尺寸限制。每个子视图通过自身“…”菜单的“扩展方向…”独立选择双向（`both`）、向右／向下（`forward`）或向左／向上（`backward`）；菜单名称随排列方向变化。选择“默认扩展方向”清除该栏目的显式设置，菜单同时显示当前默认方向。没有组合级方向切换按钮或统一方向菜单。

未显式配置时，当前未折叠的最右／最下一个子视图默认双向，其余默认向右／向下。排序、折叠、移除或新增栏目后重新判断默认方向；显式设置随栏目身份保存，不因位置变化而改变，也不影响其他组合中的同名栏目。

向右／下只借后方窗格的余量，保持左／上边界；向左／上只借前方余量，保持右／下边界；双向允许两侧重新分配。单向连续切换保留允许范围外的当前尺寸，借不到足够空间时限制增长，不反向借空间或制造额外滚动。移出整个组合后统一恢复基础比例。

旧布局的统一 `hoverDirection` 仍兼容读取：旧方向转换为现有栏目各自的显式选择，因此升级后保留原有表现。读取不写设置，下次修改该组合时才保存为 `hoverDirections`；已有逐栏映射时优先使用映射。恢复某栏默认只删除该栏的显式项，其他旧选择保留；新增栏目按新的位置默认处理。

<a id="combined-hover-size"></a>

#### 4.2.5 栏目展开占比

在组合内某个子栏目的“…”菜单中选择“设置展开占比…（Set Hover Expansion Size…）”，输入 `1–100` 的整数。例如输入 `65`，表示悬停后目标为组合可用宽度的 `65%`；垂直排列时按可用高度计算。可用区域扣除组合总工具栏、分隔条和折叠栏目占用，并非整个 VS Code 窗口。菜单显示当前目标值或“默认展开”，已有自定义值时提供“恢复默认展开占比”。取消输入、无效输入和重复确认相同值不会保存。

展开占比仅属于当前组合中的该栏目，按栏目身份保存，排序后仍跟随该栏目；移除栏目会删除对应占比。另一个组合的同名栏目不受影响。基础比例仍由普通分隔条或“等分尺寸”调整，两者互不覆盖；恢复默认只删除自定义占比，回到两倍权重算法，不重置基础布局。

占比是目标而非强制尺寸。目标小于基础尺寸时不缩小栏目；邻栏仍保留横向 `160px`、纵向 `80px` 的最小尺寸。单向模式只能借用后方余量，前方已扩展栏目保持原样，因此可能达不到目标，最后一栏仍不会反向扩展。双向模式可向两侧分配空间，但同样受最小尺寸限制。配置无需重载；菜单和按钮区保持当前尺寸，返回内容区并产生新的鼠标移动后再应用。筛选、滚动、固定状态和语义查询不因设置占比而重置。

#### 4.2.6 操作区保护与时间配置

鼠标进入组合总工具栏、窗格标题工具栏、代码预览顶部操作区或搜索／结果工具栏时，会取消等待并将动画冻结在当前可见尺寸，按钮不会随动画继续移动。返回内容区并产生新的鼠标移动后重新等待触发；在操作区切换扩展模式只保存选择，离开后再应用尺寸变化。此暂停规则同时适用于双向模式。

`cInsight.combinedViews.hoverEnterDelay` 控制触发等待，默认 `200` 毫秒；`hoverAnimationDuration` 控制扩展/恢复动画，默认 `200` 毫秒；`hoverLeaveDelay` 控制移出整个组合后的恢复等待，默认 `250` 毫秒。这三项均位于 `cInsight.combinedViews` 下，接受 `0`–`10000` 的整数，作用于所有组合，修改后无需重载；`0` 分别表示立即扩展、无动画和立即恢复。等待期间修改对应时长会按新值重新计时。水平排列的展开窗格至少 160 像素宽，垂直排列至少 80 像素高；空间不足时组合内部滚动。只有一个展开窗格时不扩展。拖动分隔条、选中文本、按住鼠标或打开菜单时暂停自动调整；系统启用减少动态效果时始终不播放过渡动画。悬停不会抢焦点或触发语义查询，也不会改变外部原生窗口的尺寸。

#### 4.2.7 共享结果与局部状态

同一功能在多个位置显示时共享查询结果、业务筛选和固定/锁定状态：调用者与被调用者仍共用固定状态，引用独立固定，代码预览共用目标及锁定。树的局部过滤、展开、选择和滚动位置属于各自窗格；文档符号与工程文件共享功能锁，但过滤词和自动定位按各显示实例处理。工具栏操作优先作用于发起操作的显示位置，编辑器命令优先使用最近操作且可见的相应位置，没有可见位置时打开原栏目。

同一功能有任一显示位置可见就保留该功能的可见需求；隐藏整个组合、折叠或移除窗格会撤销对应显示位置的需求。重复加入不会建立第二个分析引擎或第二份语义查询控制器；引擎自己的后台索引不受窗格悬停控制。

#### 4.2.8 主题与字体

组合窗格的横纵滚动条、界面字体、输入框和焦点样式随 VS Code 主题更新，支持深色、浅色及高对比度主题。代码字体和字号使用 `editor.fontFamily`、`editor.fontSize`；预览固定配色仍按 `cInsight.codePreview.colorScheme` 和 `tokenColors` 显示。主题与字体更新直接作用于样式，保留当前筛选、展开及滚动位置。

#### 4.2.9 布局保存与配置示例

名称、功能顺序、方向及比例保存在当前 VS Code 用户配置中，跨工程共用；外部停靠位置由 VS Code 保存。配置中不包含工程文件路径或语义结果。全部默认值见[组合视图配置](#settings-combined-views)。

布局对象：`enabled` 为是否显示；`title` 为最长 80 个字符的名称，空字符串使用默认名；`direction` 可为 `horizontal` 或 `vertical`；可选的 `hoverDirections` 按栏目后缀保存 `forward`、`backward` 或 `both`，缺省按当前未折叠顺序决定；旧 `hoverDirection` 仅用于上述兼容读取。`views` 为不重复的功能后缀数组；`ratios` 为与其逐项对应的正数权重，范围 `0.001`–`1000`，省略的项按 `1` 处理；可选的 `hoverSizePercentages` 按栏目后缀保存 `1–100` 的整数目标占比，默认没有覆盖值，非法值或不在本组合中的栏目键会忽略。功能后缀为 `context`、`preview`、`references`、`callers`、`callees`、`supertypes`、`subtypes`、`includes`、`includedBy`、`history`、`bookmarks`、`workspaceSymbols`、`symbols`、`projectFiles`、`status`。

例如，在用户设置中配置下方横向阅读组合，再使用 VS Code 的“移动视图”将其放到面板：

```json
{
  "cInsight.combinedViews.slot1": {
    "enabled": true,
    "title": "代码阅读",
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

### 4.3 与 VS Code 原生视图布局的区别

VS Code 本身支持拖动视图、归组和手动调整布局。组合视图在一个原生视图内部组织 C Insight 的功能窗格，适合将代码预览、调用者和引用放在同一阅读区域。[VS Code 原生布局说明](https://code.visualstudio.com/docs/configure/custom-layout#_drag-and-drop-views-and-panels)。

| 阅读需要 | VS Code 原生视图布局 | C Insight 组合视图 |
| --- | --- | --- |
| 移动一套阅读布局 | 移动视图或容器、手动归组 | 整个组合可作为一个原生视图移动，内部顺序与比例一起管理 |
| 临时扩大当前阅读区域 | 拖动边界或折叠相邻视图 | 悬停扩展内容区，移出后恢复；单向模式保留内容起点，操作区暂停伸缩 |
| 同一功能放在多套组合中 | 使用原视图的布局位置 | 最多四个命名组合可复用同一功能，共享结果，各自保留树的局部筛选、展开和滚动 |
| 跨工程复用内部布局 | 原生停靠位置由 VS Code 保存 | 组合名称、功能顺序、方向及比例存入用户设置，跨工程共用 |
| 可以组织哪些内容 | 原生视图及其他扩展贡献的视图 | 仅 C Insight 的 16 个功能；独立视图继续可用，关系图仍在编辑器标签页中打开 |

<a id="shared-interactions"></a>

## 5. 共性交互与浏览工具

### 5.1 源码结果的键鼠导航

- 在上下文（Context）、引用（References）、调用者（Callers）、被调用者（Callees）、类型/包含层次、导航历史（Navigation History）、书签（Bookmarks）、符号结果和工程诊断（Project Diagnostics）中单击源码位置节点：更新代码预览，不主动移动主编辑器。
- 双击同一源码位置节点：在主编辑器中打开代码预览所显示的同一位置并居中。文档符号（Document Symbols）也遵循此规则；具有子项的节点仍通过左侧展开箭头展开。双击本身不会让上下文、代码预览、引用、调用者或被调用者跟随新编辑器光标刷新；使用鼠标或键盘将编辑器光标移动到其他位置后，才恢复现有的随光标刷新。文档符号和工程诊断仍会立即跟随活动文件。
- 在位置节点的右键菜单中选择打开位置（Open Location）：在主编辑器中打开。

从代码预览、源码结果树、转到定义或关系图打开源码后，可用 VS Code 原生后退/前进命令或绑定它们的鼠标侧键，在原位置与目标位置之间切换。代码预览自己的前进/后退历史独立管理。

上述结果视图统一使用自绘树。C Insight 将同一名称在 `cInsight.navigation.doubleClickInterval` 时间内的第二次点击识别为双击：第一次立即预览，第二次在编辑器打开，始终保持分支展开状态。展开/折叠只通过左侧箭头或左右方向键执行；无源码位置的普通分组名称不触发导航。Enter 直接打开，空格预览，上下方向键以及 Home/End 移动选择并预览。普通结果视图内容顶部提供全部折叠和当前已展开结果的本地筛选图标，Ctrl+F/Cmd+F 打开筛选，Escape 清空并关闭。文档符号与工程文件使用常驻搜索框，筛选规则分别见 [文档符号](#view-document-symbols)与[工程文件](#view-project-files)小节。右键菜单继续提供打开位置、复制引用和书签等对应动作。符号搜索保留原有激活分类器。双击与 Enter 跳转沿用上述延迟跟随规则；打开位置、转到定义、代码预览内打开和关系图导航仍保持原有的立即跟随行为。完整范围与回归项目见[自绘结果树交互与维护](../development/custom-result-trees.zh-CN.md)。

### 5.2 调用层次通用操作

#### 5.2.1 共享固定状态

调用者和被调用者各自显示固定/取消固定（Unpin）按钮，但共用一个调用层次（Call Hierarchy）固定状态。任意一边切换后，另一边会同步。

固定后仍允许：

- 显式显示传入/传出调用（Show Incoming/Outgoing Calls）
- 展开节点或展开到指定深度
- 搜索已加载节点
- 查找调用者/被调用者路径（Find Caller/Callee Path）
- 导出
- 选择节点更新代码预览（Code Preview）

#### 5.2.2 展开与安全限制

- 默认按需展开。
- 展开到指定深度（Expand to Depth）可加载指定深度。
- 停止调用层次展开（Stop Call Hierarchy Expansion）可取消批量展开。
- `maximumDepth` 限制语义函数关系的最大展开深度；同一层的多个调用点不额外增加语义深度。
- `maximumNodes` 限制当前树创建的节点总数，每一个平铺调用点均计为一个节点；调用者和被调用者仍分别计算预算。
- Incoming 和 Outgoing 使用独立 LRU 缓存。
- 源码编辑先标记结果过期并将缓存置为待失效，下次实际请求时统一清理；引擎重启及调用树配置变化按各自流程使缓存失效。

启用工作区会话恢复（Workspace Session Restore）时，调用者（Callers）和被调用者（Callees）分别保存实际展开的节点路径。重新打开工作区后，只重新查询并展开这些分支；已折叠分支及其后代不会因为树中其他位置曾达到更深层级而被恢复。每个方向最多保存 500 条稳定路径，恢复查询仍受 `maximumDepth` 和 `maximumNodes` 约束。旧版本只保存最大深度的快照仍可按原方式恢复。

#### 5.2.3 搜索已加载节点

只搜索已经加载到内存中的调用点节点，不会为了搜索偷偷展开整棵调用树。同名函数的不同调用位置分别出现，选择结果会在树中定位到对应调用行。

搜索已加载的调用者/被调用者（Search Loaded Callers/Callees）只搜索已经加载进树的可导航节点，不触发新提供程序（Provider）查询；调用者搜索包含已经加载的声明行，同名函数的不同调用位置仍作为不同结果并定位到各自行。声明行不是调用关系，不参与 `maximumNodes` 的调用点预算、深度、递归、路径、会话展开状态或 Text/JSON/Mermaid 语义导出。调用导出继续保留重复调用点的 URI 和行号。查找调用者/被调用者路径（Find Caller/Callee Path）仍按语义函数关系搜索，不会因为调用点或声明行而重复遍历同一关系。

#### 5.2.4 查找调用路径

从当前根节点沿调用关系搜索到目标函数名或限定名片段：

- 调用者（Caller） Path 沿 Incoming 方向搜索。
- 被调用者（Callee） Path 沿 Outgoing 方向搜索。
- 避免同一路径内的循环。
- 受独立的深度、路径数量和访问节点数量限制。
- 选择找到的路径后，在代码预览（Code Preview）中预览目标定义（Definition）。

#### 5.2.5 导出已加载调用树

可导出当前已经加载的树：

- Text
- JSON
- Mermaid `.mmd`
- 包含 Mermaid fenced code block 的 Markdown `.md`

导出不会触发隐藏的自动展开。

<a id="horizontal-call-tree"></a>

#### 5.2.6 横向分叉树（Horizontal Tree）

调用者（Callers）和被调用者（Callees）默认使用纵向列表。点击相应视图标题栏的布局按钮，或从命令面板运行“C Insight：切换调用者布局”或“C Insight：切换被调用者布局”。扩展分别记住两个方向的选择，同一方向的独立视图与组合视图（Combined View）共享布局偏好。

横向分叉树将根节点放在左侧，每展开一级就向右多显示一列。节点中的 `:行号` 对应实际跳转位置，悬停可查看文件路径和位置详情。例如，`add` 在第 12、25 行各调用了一次 `report`，树中会保留两个 `add` 节点，从第一个节点可继续追踪谁调用了 `add`。

- 单击节点在代码预览（Code Preview）中查看源码，双击或按 Enter 在编辑器中打开。使用节点右侧的 `+`、`−` 或左右方向键展开和折叠。
- 拖动画布空白处可平移，滚轮上下滚动，Shift + 滚轮左右滚动。筛选时保留匹配节点的上级路径。
- 再次切换可回到纵向列表。切换保留已展开分支和选中节点，不重新查询调用关系。

<a id="type-hierarchy-tools"></a>

### 5.3 类型层次通用操作

窗口行为：- 展开节点：懒加载下一层关系。
- 单击节点：以定义（Definition）模式更新代码预览（Code Preview），并写入导航历史（Navigation History）。
- 双击节点：在主编辑器中打开同一类型位置。
- 右键打开位置（Open Location）：在主编辑器打开。
- 右键 Add Bookmark：保存类型位置。
- 搜索已加载内容（Search Loaded）父类型/子类型：先按 Class/Struct/Interface 等类型种类和 queried/supertype/subtype 关系过滤，再用输入框搜索名称、关系、文件或路径。结果显示继承深度和完整已加载路径；选择后定位原树节点。
- 展开到指定深度（Expand to Depth）：批量加载指定深度。
- Stop 类型层次 Expansion：取消正在进行的批量展开。
- 窗口 `...` 菜单可导出 Text、JSON 或 Mermaid。

每个类型节点会显示 Class、Struct、Interface 或 Type 种类。将鼠标悬停到节点可查看：

- `queried-type`、`direct-supertype` 或 `direct-subtype` 关系。
- 关系来自 `textDocument/prepareTypeHierarchy`、`typeHierarchy/supertypes` 或 `typeHierarchy/subtypes`。
- `semantic` 置信度，表示关系由 clangd 语义协议直接返回。
- 完整声明文件、行、列以及 clangd detail。
- 重复节点表示相同稳定类型身份已在树中其他位置加载；cycle 节点表示相同身份出现在当前祖先路径中。两者会说明停止继续展开的原因。

JSON 导出的每个类型节点包含 `kind`、`relationship` 和结构化 `evidence`；Text 导出在节点后以花括号附加同等信息。Mermaid 仍保持简洁标签，并始终使用 “父类型 → 子类型”的语义方向。

搜索只遍历当前已经加载的节点，不会调用 clangd，也不会展开隐藏分支。同一类型通过不同继承路径出现时保留为不同搜索结果，路径信息用于区分具体位置。

类型层次导出还包含当前已加载子图的统计：

- `loadedNodes` 和 `maximumLoadedDepth`。
- 尚未展开的 `unexpandedNodes`。
- Class、Struct、Interface 等 `kinds` 计数。
- queried/supertype/subtype `relationships` 计数。
- duplicate、cycle、maximum-depth、maximum-nodes 等 `states` 计数。
- `truncatedBy.maximumDepth` 和 `truncatedBy.maximumNodes` 独立标志。

JSON 将统计放在顶层 `summary`；Text 使用 `# Summary` 首行；Mermaid 使用 `%% Summary` 注释，因此不改变图的节点标签或边方向。统计只反映当前已加载子图，不会为了导出展开节点或产生新的 clangd 请求。

树会检测递归和重复节点，并受最大深度及最大节点数限制。源码变化、clangd 重启或类型层次配置变化后，已有结果显示已过期（stale），需要重新执行“显示父类型/子类型”。当前树不写入工作区会话（Workspace Session），重开工作区后需要重新查询。普通 C 代码没有类继承关系，通常不会返回结果。

<a id="include-hierarchy-tools"></a>

### 5.4 包含层次通用操作

窗口行为：- 展开节点：懒加载下一层，不预先加载整棵树。
- 单击节点：在代码预览（Code Preview）显示产生关系的 `#include` 源码行。
- 双击节点：在主编辑器中打开代码预览所显示的同一 `#include` 关系行。
- 右键打开位置（Open Location）：打开被包含文件；未解析节点打开 include 所在源码行。
- 右键 Add Bookmark：保存已解析文件。
- 搜索已加载内容（Search Loaded）包含文件/被包含关系：只搜索已加载节点。
- 展开到指定深度（Expand to Depth）：在限制范围内批量展开，可用各视图自己的停止展开（Stop Expansion）取消；不会停止另一个方向的展开。
- `...` 菜单可导出 Text、JSON 或 Mermaid；Mermaid 箭头始终表示 “包含者 → 被包含者”。

节点会标记 workspace header、workspace source、system、external、unresolved，并检测 cycle 和 duplicate。系统头默认不显示，以避免树过大；可通过配置启用。条件编译分支按文本解析，C Insight 不运行预处理器，因此结果代表源码中可见的 include 指令，不保证某个具体构建配置一定启用。

包含文件/被包含关系当前不写入工作区会话（Workspace Session），重开工作区后需要重新查询；因此不会仅因会话恢复就在后台建立被包含关系反向索引。

### 5.5 标题栏与层次导出

标题栏主要操作使用紧凑的 VS Code 主题图标（Theme Icon）；悬停图标可查看本地化的完整命令名称，命令面板也保留完整文字。上下文、代码预览、引用、调用者、被调用者和文档符号共用刷新图标，清除书签筛选使用清除图标，不再显示占据一行的文字按钮。

调用者（Callers）、被调用者（Callees）、父类型（Supertypes）、子类型（Subtypes）、包含文件（Includes）和被包含关系（Included By）的标题栏采用统一顺序：显示（Show）、展开到指定深度（Expand to Depth）、搜索已加载内容（Search Loaded）、停止展开（Stop Expansion），再显示该关系特有的操作。Text、JSON、Mermaid 导出统一位于 `...` 溢出菜单并保留文字名称。某个窗口不支持的关系特有功能不会显示，例如只有调用者/被调用者提供路径查找（Find Path）。

批量展开被取消、达到 `maximumDepth` 或达到 `maximumNodes` 后，对应窗口顶部会显示状态行，并指出需要调整的配置。取消不会清除已经加载的节点。位于绝对深度上限的终端节点会附加 `max depth`，用于区别“没有下级关系”和“因安全上限不再查询”。

六个层次视图共用同一套 Text、JSON 和 Mermaid 导出格式，导出只读取已经加载的节点，不触发隐藏查询。JSON 顶层包含 `schemaVersion`、`relation`、`direction`、`edgeDirection` 和 `roots`；节点统一包含 `name`、`description`、`uri`、可选的 `sourceUri`/`line`、`states` 和 `children`。`states` 会规范化记录 duplicate、cycle、recursion、maximum-depth、maximum-nodes、cancelled 和 possible-indirect-call 等状态。Mermaid 箭头始终表示真实语义方向，而不是窗口树的视觉父子方向。

### 5.6 固定、锁定与过期状态

| 状态 | 作用 |
| --- | --- |
| 上下文（Context）固定 | 暂停整个自动光标跟随链路 |
| 引用（References）固定 | 只阻止自动替换引用 |
| 调用层次（Call Hierarchy）固定 | 同时阻止自动替换调用者（Callers）和被调用者（Callees） |
| 代码预览（Code Preview）锁定 | 只阻止编辑器光标自动替换预览 |
| Reliability | 表示当前工程条件可能影响新查询的完整性 |
| 已过期 | 表示窗口里的结果生成后，相关环境又发生了变化 |

以下情况会标记结果已过期：

- 活动源文件修改
- clangd 重启
- 后台索引重新开始
- 分析配置变化
- 当前编译数据库变化

旧结果不会被删除，仍可预览、搜索和导出。重新执行对应的引用或调用层次查询后清除已过期。

活动 `compile_commands.json` 发生变化时，clangd 模式会询问是否重启 clangd 以重新载入全部编译命令；Microsoft 模式不会启动或重启 clangd，而是在结果仍然已过期时提供 **Reload Window**。Microsoft C/C++ 是否实际读取该数据库，仍取决于其自身的 `compileCommands` 等配置。

### 5.7 快捷键与编辑器菜单

| 操作 | 快捷键 |
| --- | --- |
| Go to 定义（Definition） | `F12` |
| 查找所有引用（Find All References） | `Shift+F12` |

C/C++ 编辑器右键菜单中的 C Insight 入口位于前部导航区域，紧接 clangd 扩展的 **Switch Between Source/Header**（该命令显示时），两者之间有原生分隔线。C Insight 内部依次为：打开视图、为以下符号添加书签：当前符号、显示包含文件、显示被包含关系、显示关系图、显示文件关系图、**C Insight：符号导航（Symbol Navigation）**。符号导航子菜单包含转到定义、查找所有引用、显示传入调用、显示传出调用、显示父类型和显示子类型。调用命令适用于 C/C++，类型命令适用于 C++/Objective-C++。命令面板、F12/Shift+F12、栏目工具栏、结果右键菜单和 VS Code 自带菜单保持原有入口。

<a id="relationship-graph"></a>

## 6. 关系图（Relationship Graph）

### 6.1 打开调用图、类型图与文件图

在 C/C++ 文件中通过编辑器右键菜单或命令面板执行 **显示关系图（Show Relationship Graph）**，会在编辑器区域旁边打开综合关系图标签页。光标位于函数或方法时，会先尝试使用标准调用层次（Call Hierarchy）建立函数根；光标位于 C++ class、struct 或 interface 时，使用标准类型层次（Type Hierarchy）建立类型根。两者都不可用时退回活动文件根，可继续展开包含文件（Includes）或被包含关系（Included By）。

需要明确查看文件包含关系时，建议执行 **显示文件关系图（Show File Relationship Graph）**。该命令忽略光标下的函数或类型，直接以活动 C/C++ 源码或头文件作为文件根。

### 6.2 画布与展开操作

当前可用操作：

- 鼠标滚轮缩放，拖动画布平移。
- Fit：把当前图适配到可视区域。
- Reset Layout：恢复默认缩放和位置。
- Collapse Branch：隐藏当前节点向远离根方向延伸的已加载分支；只改变画布可见性，不删除节点、关系或查询缓存。
- Expand Branch：重新显示当前节点已折叠的分支，不会重新查询语义引擎或文件。
- Call、Inheritance、Include、定义（Definition）：过滤对应边。Call 使用蓝色实线、Inheritance 使用紫色虚线、Include 使用绿色点线、定义使用橙色点划线；循环或递归关系使用错误色强调，工具栏中始终显示图例。
- 展开调用者（Expand Callers）：为当前选中函数加载直接调用者。
- 展开被调用者（Expand Callees）：为当前选中函数加载直接被调用函数。
- 当根或选中节点为类型时，上述两个按钮自动显示为 Expand 父类型（Supertypes）和 Expand 子类型（Subtypes），分别加载直接基类和直接派生类。
- 当根或选中节点为文件时，按钮自动显示为 Expand 被包含关系和 Expand 包含文件。前者查询哪些文件包含当前文件，后者解析当前文件包含了哪些文件。
- 展开到指定深度（Expand to Depth）：从当前选中函数开始，同时逐层加载调用者和被调用者；从类型节点执行时同时加载父类型和子类型，从文件节点执行时同时加载被包含关系和包含文件。输入值表示相对选中节点的展开层数，并受 `maximumDepth`、节点和边上限约束。
- Stop：取消当前准备或展开请求；已加载节点继续保留。
- 搜索（Search）：在已加载节点中按名称、详情和路径搜索，选择后居中并更新代码预览（Code Preview）。
- Export：把当前已加载图导出为 Text、JSON 或 Mermaid；也可从命令面板分别执行三个 Export 关系图命令。
- 单击节点：更新代码预览。
- 双击节点：在主编辑器打开文件。
- 右键节点：可展开调用者/被调用者、展开到指定深度、加入书签（Bookmarks）、打开位置或把节点居中。
- 源码、clangd、编译数据库或图配置变化后显示已过期（stale）。

### 6.3 节点状态

节点底部状态：

- `expandable`：可以继续查询关系。
- `expanded`：至少一个方向已经查询；再次展开会使用已加载结果或共享缓存。
- `duplicate`：相同语义实体从其他路径再次到达并合并到该节点。
- `cycle`：节点参与当前已发现的递归或循环关系。
- `unresolved`：Include 目标未能解析，不能继续展开。
- `collapsed`：分支仅在画布中隐藏，数据仍然保留。
- `revalidated`：从静态会话恢复后，已按当前位置重新取得当前语义引擎节点。
- `missing`：保存的位置对应文件已经不存在，不能预览或继续导航。

### 6.4 跨关系浏览

综合关系操作位于节点右键菜单，且都需要用户明确执行：

- `Add Defining File`：函数或类型节点添加其定义所在源码/头文件，生成 `File → Symbol` 定义边。新增文件节点可继续 Expand 包含文件或 Expand 被包含关系。
- `Add Type Members`：类型节点读取已知文档符号，并通过 clangd 为可调用成员准备调用层次节点，生成 `Type → Member` 定义边。新增成员可继续 Expand 调用者/被调用者；可用 Stop 取消，已经加入的成员继续保留。
- `Add Containing Type`：函数/方法节点添加包含它的 C++ 类型，生成 `Type → Member` 定义边。对于类外实现，会尝试从 `Type::method` 限定名定位类型。

由此可在一张图中从函数连接到文件、从文件展开 Include、从方法连接到类型、再从类型展开继承或其他成员。跨关系操作不会随节点选择、普通展开、搜索或导出自动执行，并统一受 `maximumDepth`、`maximumNodes` 和 `maximumEdges` 限制。定义过滤只隐藏归属边，不删除其两端节点；折叠、搜索、统计和导出继续适用于混合图，导出格式使用 `defines` 作为该关系的稳定名称。

状态栏以“可见数/已加载总数”显示节点与边。例如 `12/20 nodes · 9/16 edges` 表示当前因关系过滤或分支折叠只显示部分内容。关系过滤不会删除数据，导出仍针对完整的已加载图。

### 6.5 查询、缓存与失效

图使用有严格 CSP 的 SVG Webview。文件读取、位置验证和导航都在扩展宿主中执行；Webview 不读取本地文件，也不直接请求 clangd。隐藏或未打开图时不会产生关系查询。调用者/被调用者树与图共享有界 Incoming/Outgoing 请求缓存，父类型/子类型树与图也共享类型层次请求缓存；包含文件/被包含关系（Included By）树与图共享 include resolver、正向结果缓存和反向索引。图的节点和展开状态不会替换原有树。

源码修改只把已加载关系图标记一次为已过期；在用户刷新或重新查询前，后续连续按键不会重复发布相同的图快照。

调用边始终表示调用者（Caller） → 被调用者（Callee）。相同函数会合并成一个节点；形成回路的边标记 direct-recursion 或 indirect-recursion。`defaultDepth=1` 时显式显示（Show）会加载根的第一层调用者和被调用者；设为 0 时只准备根。选择任意已加载函数后仍可按需继续展开，直到达到深度、节点或边上限。默认分层布局把调用者放在根左侧、被调用者放在根右侧；画布状态文字会报告展开进行中、取消、失败或达到资源上限。继承边始终表示 Supertype → Subtype，基类位于类型根左侧，派生类位于右侧；重复类型会合并，循环继承关系具有与调用图相同的防无限展开处理。类型查询只在显式打开类型图或展开类型节点时执行，隐藏或未打开关系图不会产生查询。

Include 边始终表示 Includer → Included，即“包含者 → 被包含文件”。包含者位于左侧，被包含文件位于右侧；无法解析的 include 会显示为 unresolved 节点并指向原始 `#include` 行。系统头仍由 `relationshipGraph.includeSystemHeaders` 控制。打开文件图、展开包含文件、搜索、过滤和导出都不会建立被包含关系反向索引；只有明确执行 Expand 被包含关系，或从文件节点明确执行双向展开到指定深度，才会扫描工作区。取消扫描不会发布不完整索引。

### 6.6 键盘导航

键盘操作：

- `Tab`：依次进入工具栏按钮和图节点。
- 方向键：从当前节点移动到空间上最近的对应方向节点。
- `Enter`：在代码预览预览当前节点。
- `Shift+Enter`：在主编辑器打开当前节点。
- `Space`：折叠或展开当前节点的已加载分支。
- `Shift+F10`：打开节点操作菜单。
- 画布聚焦时按 `F`：Fit；`+` / `-`：缩放。

建立新图根时会自动执行一次 Fit。后续展开不会自动改变缩放和平移，已有节点位置也尽量保持不变；需要重新查看全图时手动执行 Fit。

### 6.7 大型图渲染与性能

大型图的画布使用视口虚拟化：语义模型仍保留全部已加载节点和边，但 SVG DOM 只创建当前可视区域及其周边缓冲区中的元素。平移到其他区域时按动画帧增量复用、加入或移除 SVG 元素；这不会改变统计、搜索、折叠或导出结果。连续的展开消息、拖拽、缩放和窗口尺寸变化会合并到每个浏览器动画帧最多一次渲染。

状态文字的悬停提示显示最近一次画布渲染耗时和实际渲染的视口节点数。单次渲染超过 50 ms 时，C Insight 输出窗口会记录节流后的 `Slow 关系图 render` 诊断；同类提示五秒内最多记录一次。关闭关系图标签页时会取消展开并释放该图的宿主模型、布局位置和 Webview SVG 缓存。

<a id="update-model"></a>

## 7. 总体更新逻辑

C Insight 有两类查询。

### 7.1 自动光标跟随

当 `cInsight.followCursor` 为 `true` 时，光标停在 C/C++ 符号上会触发：

1. 等待 `cInsight.followCursorDelay`。
2. 根据当前实际可见的窗口计算需要的请求。
3. 只查询这些窗口显示内容所需的基础信息。
4. 如果引用（References）或上下文（Context）与调用窗口需要详情，再等待 `cInsight.followCursorDetailsDelay` 后查询。

移动光标会取消尚未完成的旧查询，避免慢查询覆盖新结果。上下文、代码预览（Code Preview）、引用、调用者（Callers）和被调用者（Callees）全部隐藏时，不执行自动光标语义查询。

编辑源码不会触发上述导航查询。文本变化会取消正在等待或执行的自动查询，并保留当前结果；无论字符输入得快还是慢，输入、删除、粘贴或格式化所连带产生的一个或多个光标/选择事件都不会被当作主动导航。编辑门控会保持到鼠标、方向键或其他选择命令真正移离本次编辑位置，此时立即恢复查询；显式刷新、查找引用和显示传入/传出调用始终绕过该保护。为兼容 VS Code 在一次编辑中报告与插入终点略有差异的选择位置，控制器只在紧邻文本变更的短事件关联窗口内接受这种偏差，不会把后续方向键长期吞掉。

主动移动光标时，C Insight 会先执行不访问分析引擎的目标判断：在同一个标识符范围内移动不重复查询，明确的空白位置直接保留结果；分析引擎已经确认无符号的位置会按 URI、文档版本和源码范围暂存，返回该位置时不再查询。编辑文档会使对应记录失效。不同位置中拼写相同的名称不会仅凭文本被视为同一符号，标点位置也仍交给提供程序（Provider），以保留 C++ 运算符等语义能力。

自动基础查询的定义（Definition）、声明（Declaration）、Call Root、悬停信息（Hover）和 Symbol Info 全部为空时，当前位置视为没有可导航符号。此时保留已有的上下文（Context）、代码预览、引用（References）、调用者和被调用者结果，不再显示空位置提示，也不会继续发起该位置的延迟引用或调用数量详情查询。切换到非 C/C++ 编辑器仍按原逻辑清空导航结果。

视图独立调度规则：

| 可见视图 | 自动查询 |
| --- | --- |
| 仅上下文 | 定义（Definition）、声明（Declaration）、Call Root、悬停信息（Hover）、Symbol Info；关系数量显示为未查询 |
| 仅代码预览（Code Preview） | 定义 |
| 引用 | 定义、声明、Call Root、引用 |
| 调用者 | Call Root；展开节点时才查询传入调用（Incoming Calls） |
| 被调用者 | Call Root；展开节点时才查询传出调用（Outgoing Calls） |
| 上下文 + 调用者 | 额外查询第一层调用者（Caller）数量 |
| 上下文 + 被调用者 | 额外查询第一层被调用者（Callee）数量 |
| 全部隐藏 | 不执行自动光标语义请求 |

文档符号（Document Symbols）也使用独立可见性：窗口隐藏时不查询；打开窗口时立即查询当前活动文件。clangd 后台索引、工程诊断（Project Diagnostics）、书签文本重定位、会话自动保存和用户主动执行的命令不受窗口隐藏影响。

### 7.2 显式查询

以下操作属于显式查询：

- 查找所有引用（Find All References）
- 显示传入调用（Show Incoming Calls）
- 显示传出调用（Show Outgoing Calls）
- 刷新（Refresh）

显式查询可以更新对应结果，即使引用（References）或调用层次（Call Hierarchy）已固定（Pin）。固定的主要作用是阻止普通光标移动替换结果，而不是完全禁止更新。

显式查询不受无符号位置保护：如果用户在空白或其他无符号位置主动执行刷新、查找所有引用或显示传入/传出调用，对应窗口仍会显示该位置的实际空结果。这一区分保证普通光标移动不会破坏浏览上下文，同时保留用户主动确认当前位置的能力。

### 7.3 Microsoft 查询、缓存与资源控制

调用者（Callers）与被调用者（Callees）共用固定（Pin）状态：固定后光标移动不会替换两棵树，但显式执行显示传入/传出调用（Show Incoming/Outgoing Calls）或刷新（Refresh）仍允许更新到当前符号。“Microsoft 调用者：基于引用（Microsoft Callers: References-based）”是独立的模式状态行，固定/取消固定不会重复添加它。

展开到指定深度（Expand to Depth）对两个方向分别查询和缓存；incoming/outgoing 缓存彼此独立。已加载深度和精确展开路径继续写入工作区会话（Workspace Session）。分析配置或调用层次（Call Hierarchy）配置变化会立即停止展开并清空两个方向的请求缓存及 Microsoft 查询证据。源码编辑只停止当前展开、保留树并标记结果过期；缓存等到下一次实际调用层次请求才统一清理，因此连续输入只形成一次待失效状态。若展开期间恰好发生树根刷新，已经成功加载的数据和精确展开路径仍会保留；界面节点的 `reveal` 属于尽力展示，不会再反向导致语义查询失败。

显式显示传入调用（Show Incoming Calls）或显示传出调用（Show Outgoing Calls）属于方向限定请求，只准备当前函数的调用层次（Call Hierarchy）根，不再附带执行无关的引用（References）查询；如果引用窗口已有结果，也不会因这次未请求引用而被清空。真正展开调用者（Callers）时，基于引用（References-based）模式仍会为被展开节点按需查询引用。

每个实际展开的调用者语义节点还会并行请求一次定义（Definition）和声明（Declaration），并按 `cInsight.callHierarchy.cacheSize` 使用同一容量上限的独立 LRU 缓存。根节点复用光标上下文已经取得的位置，避免重复请求；隐藏、未展开、重复且不可展开或达到最大深度的节点不会查询声明。声明请求失败不会隐藏已经取得的调用者；调用者查询失败时，已经成功取得的声明仍可导航。达到调用点节点预算后，声明不计入预算，手动展开已有规范节点仍可看到声明和限制提示。cpptools 的浏览数据库尚未就绪时可能暂时返回空字段引用；C Insight 不缓存这种 Microsoft 成员字段空结果。显式执行显示传入调用（Show Incoming Calls）或刷新（Refresh）也会先使现有调用层次缓存失效，再发起新的提供程序（Provider）查询。

光标跟随分为 `followCursorDelay` 基础防抖和 `followCursorDetailsDelay` 详情延迟。可在工程诊断（Project Diagnostics）的“运行性能”（Runtime performance）中查看多窗口峰值并发、取消、按方法耗时和调用层次缓存命中。

<a id="workspace-sessions"></a>

## 8. 工作区会话与状态恢复

### 8.1 工作区快照与恢复流程

直接通过 **Open Folder** 打开的 FFmpeg 等目录就是 VS Code 单文件夹工作区，不需要 `.code-workspace` 文件。C Insight 使用 VS Code `workspaceState` 为每个文件夹或多根工作区隔离保存浏览快照。

默认每五秒自动保存，并在正常关闭时再次保存：

- 导航历史（Navigation History）的记录、当前游标和过滤条件。
- 代码预览（Code Preview）当前目标及锁定（Lock）状态。
- 引用（References）的搜索、范围和已显示数量；分组本来就由工作区配置保存。
- 符号搜索（Symbol Search）最近查询和符号类型过滤。
- 调用者（Callers）/被调用者（Callees）的根位置、两个窗口的最大已加载深度，以及分别实际展开的稳定节点路径。
- 关系图（Relationship Graph）的版本化静态图快照、当前选择、关系过滤、折叠节点和缩放/平移位置。

自动保存、面板关闭和 VS Code 退出产生的保存请求会按顺序写入，较早的异步写入不会覆盖较新的关闭状态。启动恢复期间显示可取消进度；Navigation 导航历史（Navigation History）、搜索状态、关系图、调用层次（Call Hierarchy）和代码预览分步恢复，某一部分失败不会阻止其他部分。取消会在当前步骤结束后阻止后续步骤，并保留已经恢复的状态。

当前快照仍不保存父类型（Supertypes）/子类型（Subtypes）或包含文件（Includes）/被包含关系（Included By）树的根、已加载深度和展开状态。关闭或重新加载窗口后，需要显式重新执行对应的显示（Show）命令；此项已列入备忘录，暂不实现，以避免打开大型工程时因被包含关系恢复而意外启动反向索引扫描。

重新打开相同工作区后，轻量状态直接恢复。调用关系不会直接信任旧节点，而是用保存的位置重新请求 clangd，再沿保存的稳定节点路径重新查询实际展开过的分支，并标记为从上一会话恢复。因此源码或编译数据库变化后不会把旧调用结果伪装成最新结果。对于 0.15.0 以前保存的快照，仍以最大已加载深度作为兼容恢复方式。

启动时会先完成或取消会话恢复，再启动编辑器光标自动跟随，避免恢复结果立刻被启动光标查询覆盖。保存的 `file:` 或 Remote SSH URI 会通过 VS Code `workspace.fs` 检查；远程连接恢复后仍可继续恢复，位置不可访问或文件已删除时只跳过对应代码预览、调用层次或关系图（Graph）部分并记录原因。

关系图恢复采用不同策略：直接显示上次保存的静态节点和边，不在恢复阶段请求 clangd、解析 Include 或建立被包含关系索引。恢复的函数和类型节点不保存 clangd opaque item；用户明确继续展开时，C Insight 才按保存的位置重新执行 prepare，并给节点加入 `revalidated` 状态。文件节点同样只有在明确展开时才读取关系。

只有 VS Code 退出或 Reload Window 时仍然打开的关系图才会在下次启动时恢复。用户主动关闭关系图（Graph）标签页会立即从工作区会话快照中清除关系图，之后关闭并重新打开 VS Code 不会再次出现已关闭的关系图。

恢复前会检查根文件是否仍然存在；根文件缺失时跳过整张图。其他文件若之后删除，会在用户预览或打开时标记 `missing` 并显示警告。关系图快照具有独立 schema 版本和严格大小限制；格式不兼容或内容损坏时只丢弃关系图部分，不影响其他会话状态。节点或边过多时保存为仅含根节点的降级快照，避免 workspaceState 过大。

命令面板提供：

- **Restore Previous 工作区会话（Workspace Session）**：手动再次应用已保存快照；即使关闭自动恢复也可以使用。
- **Clear Saved 工作区会话**：删除快照，并暂停当前窗口的自动保存，下次打开工作区时从空状态开始。

仅打开一个源码文件且没有打开文件夹时，不具备稳定的工程工作区作用域，不建议依赖会话恢复。

### 8.2 三类状态保存机制

| 机制 | 示例 | 重启后行为 |
| --- | --- | --- |
| VS Code 工作区配置 | 引用（References）分组、符号搜索（Symbol Search）分组、书签排序方式、深度和节点限制 | 始终由 VS Code 为该工作区保存 |
| C Insight 工作区会话（Workspace Session）快照 | 导航历史（Navigation History）、代码预览（Code Preview）、引用搜索/范围/分页、符号搜索查询/类型过滤、调用树根和加载深度、关系图（Relationship Graph）静态快照与画布状态 | `cInsight.session.restore` 启用且快照未过期时恢复 |
| 仅当前扩展运行期 | 类型/包含层次（Type/Include Hierarchy）树、书签（Bookmarks）当前过滤文本、临时加载缓存、未写入快照的交互状态 | 关闭或重新加载窗口后清除 |

书签数据本身使用独立的 `workspaceState` 持久化，不依赖工作区会话；表中的“书签当前过滤文本”仅指过滤输入，不是书签内容。

<a id="reliability"></a>

## 9. 底部可靠性状态栏

将鼠标停在底部 C Insight 状态栏上可查看原因、进度和单击后的操作。显示对号或仅显示索引进度时，单击打开工程诊断（Project Diagnostics）。有需要处理的警告或错误时，单击打开操作菜单，即使此时也在建立索引。

| 显示 | 含义 |
| --- | --- |
| `C Insight` | 当前引擎没有需要处理的运行警告 |
| `C Insight: 待加载`（Pending load）/ `待更新`（Pending update） | 时钟图标，内置索引暂不可查询。可以等待下一次查询，或单击后选择“检查内置索引”（Check Built-in Index） |
| `C Insight: 未选择分析引擎` / `C Insight: 未建立索引` | 黄色，等待选择引擎或确认建立内置索引 |
| `C Insight: 正在启动`（Starting）/ `正在重启`（Restarting） | 没有其他问题时使用默认背景 |
| `C Insight: Indexing N%` | 黄色，正在建立、重建或更新索引，工作区结果可能暂不完整。进度不计入问题数，结束后若无警告则恢复默认背景 |
| `C Insight: N 个问题`（N issues） | 黄色，分析可用，但存在缓存、索引更新或工程配置等问题 |
| `C Insight 不可用`（C Insight unavailable） | 红色，引擎启动失败或不可用。启动错误通知仍会显示 |

状态栏、悬停说明、操作菜单和工程诊断使用 VS Code 的显示语言。索引进度保留 `Indexing` 标识。路径、配置项、系统错误码和引擎原始诊断保留原文，便于对照日志。

### 9.1 按问题选择操作

菜单按问题分组，引擎不可用时优先处理启动错误。比如同时找不到 clangd 和编译数据库，先指定 clangd，启动成功后再单击黄色状态栏处理数据库。按 `Esc` 取消菜单不会打开侧栏、切换引擎或修改设置。

| 问题 | 可以选择的操作 |
| --- | --- |
| 未选择引擎或未建立内置索引 | 选择分析引擎，或在当前工程建立索引 |
| 内置索引跳过文件 | 在顶部查看预算建议、处理单文件超限或解码失败；选择“查看跳过的文件”进入工程诊断 |
| clangd 不可用 | 检查工作区信任、指定可执行文件、恢复自动查找、重试启动或查看日志，具体选项取决于失败原因 |
| 编译数据库缺失、无法读取或缺少当前源文件的编译命令 | 指定数据库、重新检测或恢复自动检测、查看配置方法。找到文件时可以直接打开检查 |
| 缺失头文件 | 打开“问题”（Problems），检查 clangd 使用的数据库和回退参数，或检查 Microsoft C/C++ 的配置 |
| 宏编码偏移不一致 | 查看兼容查询的性能提示，为当前工程启用兼容查询；已启用时可保存后重试或重新查询 |
| 内置索引更新失败、缓存异常或服务不可用 | 按提示重试更新、强制重建、查看缓存位置及原因、检查设置或重新加载窗口 |
| Microsoft C/C++ 不可用 | 打开扩展页面、核对 IntelliSense 设置或处理提供程序冲突 |

“通用操作”（Common Actions）固定在菜单末尾，提供“切换分析引擎…”（未选择时为“选择分析引擎…”）、“打开工程诊断”和“入门指南”（Getting Started）。也可以从命令面板执行 **C Insight：检查工程配置**。

### 9.2 设置 clangd 和编译数据库路径

1. 在菜单中选择“选择或输入 clangd 路径…”或“选择或输入编译数据库路径…”。
2. 粘贴路径，或点输入框右侧的文件夹按钮浏览文件。数据库也可直接输入包含 `compile_commands.json` 的目录。相对路径以工作区第一个文件夹为基准。在 WSL 或 SSH 中请使用远端路径。
3. 按回车确认。C Insight 在受信任的工作区运行所选程序的 `--version`，请只选择可信的 clangd。数据库会检查文件名、JSON 格式及编译条目。校验失败时可修改后再确认，按 `Esc` 取消。
4. 校验通过后，在顶部选择“仅当前工作区”或“设为用户默认”，确认写入 `cInsight.clangd.path` 或 `cInsight.compileCommandsDir`。建议将编译数据库路径保存在当前工作区，避免其他工程误用。clangd 模式下，路径变更生效后会自动重启并更新诊断。若文件在原路径修复，重新确认该路径即可重试。

调整内置索引预算和单文件上限时，先在顶部快速选择框（Quick Pick）选择“仅当前工作区”或“设为用户默认”，再输入 MiB 数值。按 Enter 保存后，右下角通知显示写入内容、本工程生效值和来源。“好的”只关闭通知，不会中断索引更新。“打开设置（JSON）”可核对设置文件。选范围或输入数值时按 Esc 取消。

引擎选择、路径配置、GB18030 回退及宏编码回退共用顶部保存范围选择框。核对修改内容和影响后按 Enter 写入，按 Esc 取消。右下角通知显示设置项、值和目标，提供“打开设置（JSON）”。单文件夹工程写入 `.vscode/settings.json`，已保存的工作区写入 `.code-workspace` 的 `settings`。用户默认由 VS Code 按当前配置文件管理。若存在更高优先级的设置，通知会指出当前工程仍在使用的值。

工作区内活动的 `compile_commands.json` 新建或编译命令改变时，默认在右下角询问。选择“重启 clangd”（Restart clangd）只重启这一次；“稍后”（Later）保留当前进程；“允许自动重启…”（Allow Automatic Restart…）会在顶部询问保存到当前工作区还是设为用户默认。设置在当前工程生效后立即重启一次，以后按以下规则等待。按 Esc 取消保存，或用户设置被工作区设置覆盖时，不执行这次重启。

- 数据库稳定至少 5 秒、距最近一次编辑 C/C++ 文本至少 15 秒、距上次自动重启至少 60 秒。三个条件同时满足时重启，等待时间不累加。没有编辑时通常只等 5 秒。持续编辑会一直推迟重启；移动光标、滚动、切换标签页和没有文本改动的保存不重新计时。
- 等待期间状态栏标黄，分析结果可能仍使用旧命令。单击可选“立即重启 clangd”（Restart clangd Now）、“暂缓本次自动重启”（Defer This Automatic Restart）或“关闭自动重启…”（Disable Automatic Restart…）。暂缓只针对本次命令变化，下一次不同的变化仍可触发；关闭后恢复询问。等待期间恢复到上次启动的命令会取消待办。
- 删除活动数据库或缺少可靠的启动对照时，交由用户决定是否重启。数据库暂时无法解析时会复查一次；仍无效时请到工程诊断检查文件。重启失败后自动重启暂停，可手动重试、查看日志或打开工程诊断。重新加载编译命令不保证未打开文件的旧平台索引已更新，切换平台见[交叉编译配置](cross-compilation.zh-CN.md#4-clangd-模式)。

Microsoft C/C++ 自行加载配置，结果未更新时可选“重新加载窗口”（Reload Window）。内置索引不使用编译数据库。

### 9.3 判断结果是否完整

内置索引（Built-in Index）跳过非二进制文件时，所有未忽略的跳过项合计为一个黄色警告。单击状态栏，选择“查看跳过的文件”（Review Skipped Files），在工程诊断（Project Diagnostics）中按原因展开。单击文件可查看修复建议、复制路径、重试或选择“忽略此警告”（Ignore This Warning）。忽略仅作用于当前工作区的这一文件和原因，不排除文件。可从“已忽略的警告”（Ignored warnings）恢复，也可在“管理已忽略的警告…”（Manage Ignored Warnings…）中删除旧规则。

在“工程诊断 → 内置索引”选择“批量处理跳过的文件…”（Batch Process Skipped Files…），先选操作，再按文件名、路径或原因筛选，勾选多项或全选筛选结果后按回车。可跨页忽略或恢复警告、重试、复制绝对路径、分别放宽或撤销文件大小例外。多个大小例外只需确认一次，每个文件按自己的大小计算上限。管理忽略规则和大小例外时也可多选。

解码失败时，单击文件选择“指定索引编码…”（Set Index Encoding…），或从批量处理中选择“指定所选文件的索引编码…”（Set Index Encoding for Selected Files…）。文件已入库但中文显示不对时，使用“为工程源码指定索引编码…”（Set Index Encoding for Project Sources…）。在“管理已指定的索引编码…”（Manage Index Encoding Overrides…）中可批量修改或选择“恢复自动判断”（Restore Automatic Detection）。规则按当前工作区和文件保存，选择后自动更新索引，不改写源码或新建文件的编码。

单击黄色状态栏，按实际问题依次显示“查看索引预算建议”（Review Index Budget）、“查看单文件上限”（Review File Size Limit）、“处理文件解码失败”（Resolve Decoding Failures）和“查看跳过的文件”。前三项直接在顶部快速选择框操作。文件过大时可提高上限或多选文件批准例外；解码失败时可多选指定编码、重试，或在符合条件的混合编码工程中开启 GB18030 回退。

预算不足时可选择“增大索引预算…”或“检查索引排除规则”。仅接近或达到预算、没有遗漏时不告警。预算调整生效后，索引自动更新。需要扩大查询线程内存上限时，插件自动更换线程，无需重载窗口。在状态栏悬停或查看“索引模型预算”，可跟踪本轮已纳入的模型大小和上限。参见[内置索引的跳过原因、预算估算和例外管理](builtin-index.zh-CN.md#31-找到跳过的文件)。

“查询线程堆（最近采样）”显示查询线程使用的 JavaScript 堆和上限。黄色索引保护提示表示部分符号改用基础着色或本次任务已停止。点击状态栏可检查排除设置、查看日志或关闭本次警告。查询线程退出时，点击红色状态栏选择“重启内置索引查询线程”，按提示复用快照或确认重新建库。

语法能力限制、二进制文件和已忽略的警告只作提示。手动更新或重建成功后显示普通完成通知。缓存异常或更新失败且仍能使用旧索引时，状态栏显示黄色警告；引擎不可用时显示红色。

clangd 模式下的可靠性判断依据：

- clangd 是否准备就绪（Ready）
- 后台索引是否进行中
- 是否找到编译数据库
- 当前源文件是否有编译命令
- 当前文件是否有缺失头文件

<a id="logs-and-performance"></a>

## 10. 日志与性能排查

### 10.1 视图内状态提示

引用（References）、调用者（Callers）、被调用者（Callees）、类型层次（Type Hierarchy）和包含层次（Include Hierarchy）使用统一的状态语义：

| 状态 | 图标/表现 | 含义与后续操作 |
| --- | --- | --- |
| 空闲（Idle） | 信息图标 | 尚未查询；按提示放置光标、打开窗口或执行显示/查找（Show/Find）命令 |
| 加载中（Loading） | 旋转图标 | 查询正在进行 |
| 空结果（Empty） | 信息图标 | 查询完成但没有结果，或可靠性受限时暂未找到结果 |
| 已取消（Cancelled） | 禁止图标 | 操作已取消；已加载的层级节点仍可使用 |
| 已过期（Stale） | 历史图标 | 结果早于源码或配置变化，需要重新执行对应查询 |
| 结果受限（Limited） | 警告图标 | 达到显示、深度或节点上限；当前已加载结果仍然有效 |
| 错误（Error） | 错误图标 | 查询失败；简短结论显示为主标签，具体错误放在描述和 Tooltip |

固定（Pin）状态不是查询状态，会继续使用独立的 pinned 图标。可靠性总览仍只集中显示在下方 C Insight 状态栏；各结果视图不会重复完整工程可靠性警告。

### 10.2 C Insight

在“输出”面板选择 **C Insight**。`cInsight.logLevel` 设置最低输出等级：`debug` 包含调试明细，`info`（默认）显示正常信息、警告和错误，`warn` 显示警告和错误，`error` 仅显示错误，`off` 停止新增日志。修改立即生效，不重启分析引擎，不影响通知、状态栏或工程诊断。

查看、滚动或选中输出面板中的日志不会触发源码刷新。日志包含本地时间、等级和模块名。按 `[#编号]` 关联一次异步操作。工程内路径相对于工作区根目录，多根工作区加根目录编号；外部路径用本次会话内的匿名编号表示。分享前仍需检查相对路径中的项目名称等信息。

记录扩展自身的重要状态，例如：

- clangd 定位和启动
- clangd 生命周期
- 查询失败
- 慢查询
- 编译数据库选择

查询响应慢时，在 `[Query]` 中按同一编号查看请求方法、排队时间 `waitMs`、执行时间 `durationMs` 和结果数量。`coalesced` 表示复用了处理中的请求。视图未刷新时检查 `[Refresh]` 的跳过原因或 `demand=none`、`[Navigation]` 的固定状态和 `[Preview]` 的过期结果。`[Session]` 记录会话恢复步骤；`[Search]` 和 `[Replace]` 记录范围、数量和执行结果，不输出搜索词或替换文本。

排查引擎问题时，查看 `[Engine]` 的选择来源、启动耗时、重启原因和 `[Microsoft]` 的提供程序状态。`[Index]` 中 `operation=check` 表示核对已有索引，`incremental` 表示增量更新，`build` 和 `rebuild` 分别表示建立与重建。结合 `checked`、`parsed` 和 `reused` 判断实际解析量。`[Encoding]` 给出编码分布、跳过或回退样例，每批最多 10 个，完整跳过列表见工程诊断。

排查“编译数据库已更改”提示时，在当前工作区设置 `"cInsight.logLevel": "debug"`，等待 `[CompilationDB]` 显示 `baseline=ready` 后再编辑和保存。记录 `[Editor]` 与同一编号的 `[CompilationDB]` 日志，记录 `decision=`、对比结果，以及出现的 `choice=` 或自动重启等待与完成事件，随后恢复 `info`。

- `event` 和 `mergedEvents` 说明监听器收到哪些事件、合并了几次；`activeBefore`、`activeAfter` 和 `decision` 说明为何弹窗或跳过。
- `contentChanged=false` 表示两次采样的字节一致，可能只是时间戳更新或原样写回。`contentChanged=true entriesChanged=false` 表示字节不同，但解析后的条目相同，例如仅重新排版。
- `entriesChanged=true` 时查看增删改数量和参数类别。条目或参数顺序变化也会被记录。日志异步比较相邻样本，重启决策另与 clangd 启动时的活动路径及编译命令比较；`unknown` 表示缺少可比样本，请检查 `reason`。保存与数据库事件时间相邻不能证明是谁写了文件或是否重新编译。

### 10.3 C Insight: clangd

记录语言客户端与 clangd 的日志。clangd 按惯例将普通信息也写入 stderr，C Insight 会根据 clangd 的 `I`、`W`、`E`、`V` 前缀重新分类：

- `I[...]`：Info，不是错误。
- `W[...]`：Warning。
- `E[...]`：错误（Error）。
- `V[...]`：Trace/Verbose。

因此类似 `textDocument/hover`、`prepareCallHierarchy`、`Built preamble`、`ASTWorker building file` 的普通信息不需要当作故障。真正的 `error:`、连接关闭或进程启动失败才需要重点检查。

托管的 clangd 意外退出时，C Insight 会在三分钟滑动窗口内自动重启最多四次。每次重启前，后台索引进度会复位，依赖 clangd 的现有结果会按原有机制标记为已过期（stale）；新进程进入就绪（Ready）后重新同步已打开文档。三分钟内第 5 次退出会停止自动重启，避免持续崩溃和拉起进程；此时先检查 **C Insight: clangd**，再明确执行 **C Insight: Restart clangd**，人工重启会建立新的恢复预算。

`Server process exited with signal SIGSEGV` 表示首要故障是 clangd 进程自身崩溃。其后的 `write EPIPE`、`Cannot call write after a stream was destroyed` 和 `textDocument/didOpen failed` 是待发送文档同步写入已关闭管道的次生现象，不是多次独立崩溃。C Insight 会把同一轮重复堆栈压缩为一条传输关闭诊断并自动恢复连接，但无法在插件内部修复导致 `SIGSEGV` 的 clangd 缺陷；定位根因仍需保留崩溃前的请求、文件、编译命令、clangd 版本和可用的 core/backtrace。

### 10.4 运行时性能（Runtime Performance）诊断

工程诊断（Project Diagnostics）的“运行性能”（Runtime performance）分组提供当前扩展会话的只读快照：

- 语义请求的执行中、排队中及峰值并发数量；
- 完成、失败、合并和开始前取消的请求数量；
- 已实际发送请求的平均、最大耗时以及超过 1000 ms 的慢请求数量；
- 最近一次慢请求的方法名和耗时；
- 引用（References）显示/批量输出限制命中、被省略记录数、过大导出拒绝次数；
- 引用详情缓存当前条目数和 LRU 淘汰次数；
- 编辑引发的光标刷新抑制、同一词法目标去重、已知无符号目标命中和旧上下文代码预览回写阻止次数；
- 当前生效的请求并发、引用显示/缓存及导出资源上限。

计数从当前 Extension Host 会话启动时开始累计，重载窗口后清零；它们不包含 clangd 自身进程的内存或内部索引队列。执行刷新（Refresh）工程诊断可取得最新快照。复制或导出的 Text/JSON 工程诊断报告包含相同的 `runtime` 数据；它只含方法名、数量和耗时，不记录源码、符号名或请求参数。

工程诊断顶部的 `Extension information` 折叠分组显示插件版本、开发者、许可证、VS Code、Node、操作系统架构、Local/Remote 类型和 Production/Development/Test 运行模式。这些信息也会进入复制或导出的诊断报告，便于确认问题环境。

<a id="configuration"></a>

## 11. 全部配置参数

可在 VS Code Settings UI 搜索 `C Insight`，或直接编辑工作区 `.vscode/settings.json`。

### 11.1 分析引擎与工程配置

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.engine` | string | `"clangd"` | `"clangd"`、`"microsoft"`、`"builtin"` | 选择分析后端；修改后必须 Reload Window |
| `cInsight.builtin.gb18030Fallback` | boolean | `false` | `true` / `false` | UTF-8 工程中先校验 UTF-8，失败再尝试 GB18030，替代索引自动猜测；可按文件夹配置 |
| `cInsight.builtin.maximumFileSize` | integer | `2` | 1–16 | 内置索引单个磁盘文件字节数或缓冲区 UTF-8 大小上限，单位 MiB |
| `cInsight.builtin.maximumIndexSize` | integer | `256` | 16–1024 | 内置索引序列化磁盘模型预算，单位 MiB；不是内存上限，跳过数量见工程诊断 |
| `cInsight.builtin.exclude` | array | `["**/.git/**","**/node_modules/**"]` | glob 字符串数组 | 在 files.exclude 之外排除内置索引扫描文件，按各工作区根解释；下次查询生效 |
| `cInsight.microsoft.callersMode` | string | `"references"` | `"references"`、`"native"`、`"disabled"` | Microsoft 模式的调用者（Callers）展开实现：引用（References）近似回退、cpptools 原生传入调用（Incoming Calls）或禁用；不影响 clangd |
| `cInsight.clangd.path` | string | `""` | 可执行文件路径 | 空值从 `PATH` 自动寻找 `clangd-22`、`clangd-21`、`clangd-20`、`clangd`；明确路径用于固定版本 |
| `cInsight.clangd.arguments` | string[] | `[]` | 任意 clangd CLI 参数数组 | 附加在 C Insight 管理参数之后；错误或重复参数可能导致 clangd 启动失败 |
| `cInsight.clangd.autoRestartOnCompilationDatabaseChange` | boolean | `false` | `true` / `false` | 工作区内活动编译命令变化后，等待稳定和编辑空闲再自动重启 clangd |
| `cInsight.clangd.autoRestartIdleSeconds` | integer | `15` | `5`～`300` 秒 | 自动重启前连续未编辑 C/C++ 文本的时间，不影响手动重启 |
| `cInsight.clangd.macroEncodingFallback` | boolean | `false` | `true` / `false` | 补全 GB 系编码宏定义因磁盘与编辑器字节偏移不同而遗漏的引用和调用者；资源级配置，下一次查询生效，无需重启 clangd |
| `cInsight.logLevel` | string | `"info"` | `"debug"`、`"info"`、`"warn"`、`"error"`、`"off"` | 设置 C Insight 自身的最低输出等级，立即生效 |
| `cInsight.clangd.logLevel` | string | `"info"` | `"error"`、`"info"`、`"verbose"` | 控制传给 clangd 的日志等级 |
| `cInsight.compileCommandsDir` | string | `""` | 目录路径 | 指定包含 `compile_commands.json` 的目录；相对路径按第一个工作区根解析，空值启用自动发现；不展开 `${workspaceFolder}` |
| `cInsight.fallbackFlags` | string[] | `["-std=c++17"]` | 编译参数数组 | 当前文件没有编译命令时，通过 clangd initialization options 使用的后备参数 |
| `cInsight.backgroundIndex` | boolean | `true` | `true` / `false` | 启用或关闭 clangd `--background-index` |

宏编码兼容（macro encoding fallback）用于 clangd 的 GB2312／GBK／GB18030 宏定义：当磁盘原始字节与编辑器文本的 UTF-8 字节偏移不同，定义处查询可能遗漏跨文件引用和调用者。默认关闭；首次查询存在该风险的已保存宏定义时，右下角会提示开启，并说明额外兼容查询可能影响性能。同一工作区每次窗口会话最多提示一次，“此工作区不再提醒”跨重启保存。仅设置了 GBK 编码但宏之前没有偏移差异时不提示。

选择“开启回退…”后确认保存范围。多根工作区首选“仅当前文件夹”，也可选整个工作区或用户默认。在 WSL／SSH 中，若只想影响当前远程工程，选择工作区或文件夹。工作区外文件提供“打开设置”入口。开启后可手动刷新引用或调用者；切换配置不会主动刷新固定或隐藏视图。

```json
{
  "cInsight.engine": "clangd",
  "cInsight.clangd.macroEncodingFallback": true
}
```

兼容查询核对磁盘宏身份，再合并原始引用，不按同名文本补全，也不查询宏展开后函数的全部调用者。结果按需缓存；首次查询或缓存失效后的查询可能较慢。每次兼容过程最长 10 秒，最多缓存 32 个宏、合计 20,000 个位置；超出缓存预算的结果仍完整返回。只检查已打开且已保存、大小不超过 8 MiB 的文件。修改未保存、宏身份无法确认或兼容超时时保留原始结果，并在集中可靠性状态中说明；文件保存、显式刷新、相关配置变化或 clangd 重启后重新核对。该设置不改变 Microsoft 或内置索引。

`cInsight.engine` 变化会提示 Reload Window。`cInsight.clangd.macroEncodingFallback` 在下一次查询生效；两个自动重启设置即时生效，修改它们本身不会重启；其他上述 clangd 配置只在 clangd 模式生效并触发 clangd 重启。`clangd.arguments` 中不需要添加 `--stdio`。`--query-driver` 属于这里，但 `--sysroot`、`--target`、`-mcpu`、`-I` 和 `-D` 属于每个文件的编译参数，不能作为 clangd 服务参数直接加入。C Insight 默认管理：

```text
--background-index
--clang-tidy=0
--completion-style=detailed
--header-insertion=never
--log=<配置值>
--compile-commands-dir=<发现或配置的目录>
```

诊断报告脱敏配置不会重启 clangd：

| 配置 | 类型 | 默认值 | 可用值 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.diagnostics.reportRedaction` | string | `"none"` | `"none"`、`"paths"`、`"paths-and-defines"` | 复制和导出报告时不脱敏、隐藏路径，或同时隐藏路径、宏定义与 Fallback Flags |

### 11.2 自动光标跟随

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.followCursor` | boolean | `true` | `true` / `false` | 是否根据编辑器光标自动查询上下文（Context） |
| `cInsight.followCursorDelay` | number | `200` | 50–2000 ms | 光标停稳后开始基础查询的延迟 |
| `cInsight.followCursorDetailsDelay` | number | `600` | 200–5000 ms | 基础查询完成后，加载引用（References）和第一层调用数量前的额外空闲延迟 |
| `cInsight.documentSymbols.followEditorCenter` | boolean | `true` | `true` / `false` | 是否高亮并显示包含活动编辑器可见区域中心行的最深层文档符号；只使用已加载符号，不增加语义查询 |
| `cInsight.documentSymbols.sortBy` | string | `"position"` | `"position"`、`"name"`、`"type"` | 按源码位置、名称或符号类型升序排列同层符号，保留层级；切换只重排已加载结果 |
| `cInsight.navigation.doubleClickInterval` | number | `500` | 150–2000 ms | 同一源码位置树结果连续两次激活时，被识别为双击并在编辑器中打开的最大间隔 |

大型工程可适当提高两个延迟，减少快速切换不同符号时的无效 clangd 请求。源码编辑以及同一标识符范围内的光标移动已由独立门控过滤，不需要通过增大这两个参数来避免查询。

### 11.3 代码预览（Code Preview）

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.codePreview.linesBefore` | number | `6` | 0–100 | 目标行之前显示的源码行数 |
| `cInsight.codePreview.linesAfter` | number | `8` | 0–100 | 目标行之后显示的源码行数 |
| `cInsight.codePreview.semanticHighlighting` | boolean | `true` | `true` / `false` | 控制三种引擎的预览语义着色，关闭后保留语法着色 |
| `cInsight.codePreview.colorScheme` | string | `"theme"` | `"theme"`、`"fixed-dark"`、`"fixed-light"` | 跟随主题、固定深色或固定浅色；只改变预览源码配色 |
| `cInsight.codePreview.tokenColors` | object | `{}` | 类别名到 `#RRGGBB` 字符串的映射 | 独立覆盖指定语义或词法类别的颜色；未指定类别使用所选预设 |
| `cInsight.codePreview.semanticTokenTimeout` | number | `1500` | 100–10000 | 等待语义令牌的最长毫秒数；内置索引最多等待 250 ms，超时保留语法着色 |
| `cInsight.codePreview.semanticTokenCacheSize` | number | `32` | 1–256 | clangd 和微软模式按文档版本缓存的语义令牌结果数上限 |
| `cInsight.codePreview.semanticTokenCacheMaximumMegabytes` | number | `16` | 1–256 | clangd 和微软模式已完成语义令牌缓存的近似总内存上限（MiB），与条目数限制同时生效 |
| `cInsight.codePreview.incrementalLoading` | boolean | `true` | `true` / `false` | 滚动到代码预览上下边缘时是否继续加载源码 |
| `cInsight.codePreview.loadBatchLines` | number | `50` | 10–500 | 新目标显示前在上下各预读的源码行数，也是之后每次向上或向下增量加载的行数 |
| `cInsight.codePreview.maximumLoadedLines` | number | `1000` | 50–10000 | 代码预览 DOM 同时保留的最大源码行数；超过后裁剪远离滚动方向的一端 |
| `cInsight.codePreview.restoreScrollPositions` | boolean | `true` | `true` / `false` | 返回之前的预览目标时是否恢复加载范围及水平/垂直滚动位置 |
| `cInsight.codePreview.maximumScrollPositions` | number | `100` | 10–1000 | 当前扩展会话最多保留的预览目标滚动位置数 |

源码修改后会清空该文档的语义令牌和滚动恢复缓存。修改完全位于当前已渲染行之后时不重新渲染；可能影响当前片段时，把连续输入合并到 200 ms 后只渲染一次。配色项及 VS Code 主题变化仅更新样式；其他代码预览配置变化仍清理缓存并重新渲染，滚动容量对后续记录生效。

### 11.4 引用（References）

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.references.pageSize` | number | `200` | 25–5000 | 每次添加到树中的引用数量 |
| `cInsight.references.maximumDisplayedResults` | number | `10000` | 100–100000 | 引用树中同时物化的最大结果数；显示全部（Show All）也受此限制 |
| `cInsight.references.detailRequestCacheSize` | number | `2000` | 100–50000 | Document Highlight 与签名帮助（Signature Help）两类详情请求各自保留的 LRU 缓存条目上限 |
| `cInsight.references.groupBy` | string | `"file"` | `"file"`、`"directory"`、`"function"`、`"type"`、`"confidence"`、`"evidence"`、`"flat"` | 引用的持久化分组方式 |
| `cInsight.references.autoExpandGroups` | boolean | `false` | `true` / `false` | 分组引用结果发布时是否自动展开全部分组；修改后立即应用到当前引用树，不重新执行语义查询 |
| `cInsight.includeDeclarationInReferences` | boolean | `true` | `true` / `false` | 请求引用时是否包含声明（Declaration） |
| `cInsight.includeSystemReferences` | boolean | `false` | `true` / `false` | 是否保留 `/usr/include` 和 `/usr/local/include` 下的引用 |
| `cInsight.exclude` | string[] | `["/build/", "/generated/", "/third_party/"]` | 路径片段数组 | 只要标准化后的结果路径包含任一片段，就从引用结果中过滤 |

`exclude` 是简单路径片段匹配，不是 glob。需要 Windows 兼容时，建议使用 `/` 形式的片段，因为内部会先将反斜杠转换为 `/`。

引用初始只物化 `pageSize` 条，加载更多（Load More）分页增加，显示全部（Show All）最多显示 `maximumDisplayedResults` 条。过滤仍针对完整查询结果。Copy All、Open Result List 和文件导出受 9.14 的记录数限制；文件导出显示可取消进度，超限的省略数量写入文本头或 JSON 的 `omitted` 字段。

### 11.5 导航历史（Navigation History）

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.history.maximumEntries` | number | `200` | 20–2000 | 当前 VS Code 会话中保留的最大导航记录数；超出后删除最旧记录 |
| `cInsight.history.mergeConsecutiveDuplicates` | boolean | `true` | `true` / `false` | 是否合并位置、模式和来源完全相同的连续记录 |

修改后立即调整当前已加载的导航历史（History）；降低容量会删除最旧的超额记录。是否跨重启恢复由 `cInsight.session.persistNavigationHistory` 控制。

### 11.6 符号搜索（Symbol Search）

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.symbolSearch.groupBy` | string | `"type"` | `"type"`、`"file"`、`"directory"`、`"flat"` | 符号搜索的工作区持久化分组方式 |
| `cInsight.symbolSearch.maximumResults` | number | `500` | 25–5000 | 每次查询最多显示的结果数 |
| `cInsight.symbolSearch.debounce` | number | `250` | 100–2000 ms | 停止输入后向当前分析引擎发送工作区符号查询的延迟 |

符号类型过滤不写入 VS Code 配置，但会在启用工作区会话恢复（Workspace Session Restore）时随工作区浏览快照恢复；分组配置始终保存在当前工作区。大型工程中可增加 `debounce` 或降低 `maximumResults`，减少刷新开销。

### 11.7 书签（Bookmarks）

| 配置 | 类型 | 默认值 | 可用值 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.bookmarks.sortBy` | string | `"updated"` | `"name"`、`"path"`、`"position"`、`"created"`、`"updated"` | 每个书签分组内的持久化排序方式 |

书签过滤条件是临时视图状态，不会写入工作区配置，也不会修改或删除书签。

### 11.8 调用层次（Call Hierarchy）

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.callHierarchy.defaultDepth` | number | `1` | 0–10 | 新根节点自动展开深度；默认展开第一层，0 表示保持折叠 |
| `cInsight.callHierarchy.classifyMemberCallers` | boolean | `false` | `true` / `false` | 是否按所选根变量和完整成员路径对字段/属性调用者进行三组分类；关闭时使用提供程序（Provider）原始结果并跳过额外分类工作 |
| `cInsight.callHierarchy.maximumDepth` | number | `10` | 1–50 | 手动或自动展开允许的最大深度 |
| `cInsight.callHierarchy.maximumNodes` | number | `2000` | 100–50000 | 调用者（Callers）与被调用者（Callees）每棵树各自允许创建的最大节点数 |
| `cInsight.callHierarchy.cacheSize` | number | `500` | 10–10000 | Incoming 和 Outgoing 各自缓存的函数请求上限 |
| `cInsight.callHierarchy.pathSearchMaximumDepth` | number | `8` | 1–50 | 调用者（Caller）/被调用者（Callee） Path 最大边深度 |
| `cInsight.callHierarchy.pathSearchMaximumPaths` | number | `20` | 1–500 | 单次路径搜索最多返回的匹配路径数 |
| `cInsight.callHierarchy.pathSearchMaximumNodes` | number | `2000` | 100–50000 | 单次路径搜索最多访问的语义节点数 |

修改调用层次配置会清除调用请求缓存，并触发刷新。

### 11.9 工作区会话（Workspace Session）

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.session.restore` | boolean | `true` | `true` / `false` | 是否自动保存并恢复当前工作区浏览快照 |
| `cInsight.session.persistNavigationHistory` | boolean | `true` | `true` / `false` | 是否在快照中保存导航历史（Navigation History） |
| `cInsight.session.restoreCallHierarchy` | boolean | `true` | `true` / `false` | 是否重新查询并恢复调用者（Callers）/被调用者（Callees）根和加载深度 |
| `cInsight.session.restoreRelationshipGraph` | boolean | `true` | `true` / `false` | 是否无查询地恢复退出时仍打开的关系图（Relationship Graph）静态快照 |
| `cInsight.session.relationshipGraphMaximumSnapshotNodes` | number | `1000` | 50–2000 | 会话最多保存的关系图节点数；超过时降级为仅保存根节点 |
| `cInsight.session.maximumSnapshotKilobytes` | number | `2048` | 64–8192 | 整个工作区会话序列化后的最大 KiB；超限时依次丢弃关系图（Graph）、裁剪旧导航历史（History），再丢弃次要浏览状态 |
| `cInsight.session.maximumAgeDays` | number | `30` | 1–365 | 超过此天数的快照自动忽略 |

关闭 `restore` 会同时停止自动保存与自动恢复，但仍可使用手动 Restore 命令读取已有快照。书签（Bookmarks）使用独立的持久化数据，不受这些配置影响。

### 11.10 类型层次（Type Hierarchy）

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.typeHierarchy.defaultDepth` | number | `0` | 0–10 | 新类型根自动展开的层数；0 保持折叠 |
| `cInsight.typeHierarchy.maximumDepth` | number | `10` | 1–50 | 手动或自动展开允许的最大深度 |
| `cInsight.typeHierarchy.maximumNodes` | number | `2000` | 100–50000 | 父类型（Supertypes）与子类型（Subtypes）每棵树各自允许加载的最大节点数 |

修改上述配置会清除类型层级请求缓存，并将当前结果标记为已过期（stale）。

### 11.11 包含层次（Include Hierarchy）

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.includeHierarchy.defaultDepth` | number | `0` | 0–10 | 新文件根自动展开层数；0 保持折叠 |
| `cInsight.includeHierarchy.maximumDepth` | number | `10` | 1–50 | 手动或自动展开允许的最大深度 |
| `cInsight.includeHierarchy.maximumNodes` | number | `5000` | 100–50000 | 每棵包含树各自允许加载的节点上限 |
| `cInsight.includeHierarchy.includeSystemHeaders` | boolean | `false` | `true` / `false` | 是否显示并继续展开系统头文件 |
| `cInsight.includeHierarchy.workspaceFileLimit` | number | `20000` | 100–200000 | 被包含关系（Included By）首次建索引最多扫描的源码/头文件数 |

修改这些配置会清除 include 解析及反向索引缓存，并将当前结果标记为已过期（stale）。`workspaceFileLimit` 是安全上限；达到上限时被包含关系结果可能不完整。

### 11.12 关系图（Relationship Graph）

| 配置 | 类型 | 默认值 | 范围/可用值 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.relationshipGraph.defaultDepth` | number | `1` | 0–1 | 新函数或类型根是否加载第一层关系；0 只保留根 |
| `cInsight.relationshipGraph.maximumDepth` | number | `10` | 1–50 | 图中单条关系路径允许的最大深度 |
| `cInsight.relationshipGraph.maximumNodes` | number | `500` | 50–10000 | 当前图保留的最大语义节点数 |
| `cInsight.relationshipGraph.maximumEdges` | number | `1000` | 100–50000 | 当前图保留的最大语义边数 |
| `cInsight.relationshipGraph.layout` | string | `"layered"` | `"layered"` | 图布局策略；当前仅提供分层布局 |
| `cInsight.relationshipGraph.includeSystemHeaders` | boolean | `false` | `true` / `false` | 是否允许已解析的系统头进入 Include Graph |

上述限制和布局已经同时用于 Call、Type、Include 以及混合关系图；系统头开关控制 Include Graph 是否接纳已解析的系统头。修改关系图配置会把当前图标记为已过期（stale），后续显式扩展使用新值。

### 11.13 语义请求调度

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.analysis.maximumConcurrentRequests` | number | `8` | 1–64 | C Insight 同时运行的语义引擎请求总数上限 |
| `cInsight.analysis.maximumBackgroundRequests` | number | `2` | 1–16 | 总上限内允许并发运行的 Document Highlight、文档符号（Document Symbols）等后台详情请求数 |
| `cInsight.analysis.slowRequestThreshold` | number | `1000` | 100–60000 | 语义查询被计入并输出为慢查询的耗时阈值，单位为毫秒；同时适用于 clangd 和 Microsoft C/C++ language service (cpptools) |

调度器按 Interactive、Normal、Background 三档排队。定义（Definition）、悬停信息（Hover）和层级 Prepare 等交互请求优先于已排队的普通/后台工作；已开始的 LSP 请求不会被强制抢占。使用同一取消令牌、方法和参数的相同请求共享底层 Promise；不同取消作用域不会错误合并。排队期间取消的请求不会发送给分析引擎。这些配置在下一次请求进入调度器时生效。

工程诊断（Project Diagnostics）的“运行性能”（Runtime performance）会显示最近一次语义请求、按方法汇总的次数/平均值/最大值/失败/取消数量。Microsoft 模式还会单独显示提供程序（Provider）激活耗时，从而区分扩展启动等待与定义、引用（References）、调用者（Callers）等查询自身的耗时。统计仅保存在当前 Extension Host 会话，不上传源码或遥测数据。

### 11.14 导出资源限制

| 配置 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.export.maximumResults` | number | `50000` | 1000–500000 | 引用（References）单次导出、Copy All 或 Open Result List 最多处理的记录数；超出部分会明确报告 |
| `cInsight.export.maximumMegabytes` | number | `64` | 1–1024 MiB | 引用、Call、Type、包含层次（Include Hierarchy）和关系图（Relationship Graph）文件导出的最大 UTF-8 编码大小；超限时不写文件 |

大小限制在内容生成后、文件写入前检查，避免把过大的结果写入磁盘。引用生成文本或 JSON 时可在通知进度中取消；其他层级本身已有节点上限，统一使用最终编码大小保护。

### 11.15 工程文件

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.projectFiles.sortBy` | string | `"name"` | `"name"`、`"path"`、`"type"` | 分别按文件名、相对路径或文件类型升序排列；立即重排，不重扫 |
| `cInsight.projectFiles.followActiveEditor` | boolean | `true` | `true` / `false` | 高亮活动文件；视图未聚焦且未锁定时定位，必要时清空遮挡目标的筛选；关闭立即移除标记，不影响未锁定时显式打开后的清空 |
| `cInsight.projectFiles.maximumFiles` | integer | `50000` | 1000–200000 | 文件清单加载上限；改变后在窗口可见时重新枚举，隐藏时等待再次显示 |
| `cInsight.projectFiles.persistentOpen` | boolean | `true` | `true` / `false` | 工程文件双击、Enter、右键打开默认使用普通标签；关闭后允许预览标签。资源级配置按目标文件读取，下一次打开生效，不改变其他视图 |

<a id="settings-combined-views"></a>

### 11.16 组合视图（Combined View）

以下设置均为用户级配置，跨工程共用；界面操作会写入全局用户设置。布局对象字段、完整功能后缀和示例见[组合视图布局](#combined-views)。

| 配置 | 类型 | 默认值 | 可用值/范围 | 含义 |
| --- | --- | --- | --- | --- |
| `cInsight.combinedViews.slot1` | object | `{"enabled":false,"title":"","direction":"horizontal","views":[],"ratios":[]}` | `enabled`、`title`、`direction`、`hoverDirections`、`hoverDirection`（兼容）、`hoverSizePercentages`、`views`、`ratios` | 第一个组合布局；方向和展开占比映射为可选字段 |
| `cInsight.combinedViews.slot2` | object | `{"enabled":false,"title":"","direction":"horizontal","views":[],"ratios":[]}` | 同上 | 第二个组合布局 |
| `cInsight.combinedViews.slot3` | object | `{"enabled":false,"title":"","direction":"horizontal","views":[],"ratios":[]}` | 同上 | 第三个组合布局 |
| `cInsight.combinedViews.slot4` | object | `{"enabled":false,"title":"","direction":"horizontal","views":[],"ratios":[]}` | 同上 | 第四个组合布局 |
| `cInsight.combinedViews.hoverExpand` | boolean | `true` | `true` / `false` | 所有组合的悬停扩展，与功能固定/锁定无关 |
| `cInsight.combinedViews.hoverEnterDelay` | integer | `200` | 0–10000 ms | 悬停触发等待；`0` 立即扩展，热更新已有等待 |
| `cInsight.combinedViews.hoverAnimationDuration` | integer | `200` | 0–10000 ms | 扩展/恢复动画时长；`0` 无动画，减少动态效果设置优先 |
| `cInsight.combinedViews.hoverLeaveDelay` | integer | `250` | 0–10000 ms | 鼠标移出组合后的恢复等待；`0` 立即恢复，热更新已有等待 |

<a id="configuration-examples"></a>

## 12. 配置示例与交叉编译

### 12.1 常规 CMake 工程

```json
{
  "cInsight.clangd.path": "/usr/bin/clangd-20",
  "cInsight.backgroundIndex": true,
  "cInsight.compileCommandsDir": "build",
  "cInsight.followCursorDelay": 200,
  "cInsight.followCursorDetailsDelay": 600
}
```

### 12.2 大型工程

```json
{
  "cInsight.clangd.path": "/usr/bin/clangd-20",
  "cInsight.backgroundIndex": true,
  "cInsight.followCursorDelay": 350,
  "cInsight.followCursorDetailsDelay": 1000,
  "cInsight.references.pageSize": 300,
  "cInsight.callHierarchy.defaultDepth": 1,
  "cInsight.callHierarchy.classifyMemberCallers": false,
  "cInsight.callHierarchy.maximumDepth": 8,
  "cInsight.callHierarchy.maximumNodes": 3000,
  "cInsight.callHierarchy.cacheSize": 1000,
  "cInsight.exclude": [
    "/build/",
    "/generated/",
    "/third_party/"
  ]
}
```

### 12.3 没有编译数据库的简单工程

```json
{
  "cInsight.fallbackFlags": [
    "-std=c17",
    "-Iinclude",
    "-DDEBUG"
  ],
  "cInsight.backgroundIndex": true
}
```

Fallback flags 适合简单工程或临时文件，不能完整替代每个源文件不同参数的 `compile_commands.json`。

### 12.4 交叉编译与嵌入式工程

推荐 clangd 模式继续使用真实交叉编译命令，而不是为代码浏览重新手写一套 Include Path。最小工作区配置示例：

```json
{
  "cInsight.engine": "clangd",
  "cInsight.clangd.path": "/usr/bin/clangd-20",
  "cInsight.compileCommandsDir": "build",
  "cInsight.clangd.arguments": [
    "--query-driver=/opt/arm-gnu/bin/arm-none-eabi-gcc,/opt/arm-gnu/bin/arm-none-eabi-g++"
  ]
}
```

`compile_commands.json` 应记录交叉编译器、工作目录、目标 CPU/ABI、sysroot、显式 include、宏和生成头文件。`--query-driver` 只允许 clangd 执行可信驱动以提取目标和系统头路径；它不会替数据库选择编译器。该允许列表应使用明确的工具链绝对路径，避免匹配工作区或不可信目录。

嵌入式 Linux 的 `--sysroot` 是源文件编译参数，应出现在数据库或 `.clangd` 的 `CompileFlags` 中，不能直接写进 `cInsight.clangd.arguments`。工具链已经内置目标搜索规则时不必重复指定；应以 `-dumpmachine` 和 `-E -v` 的实际目标及 C/C++ 头文件搜索路径为判断依据。

Microsoft 模式还必须在 `c_cpp_properties.json` 中配置 `compileCommands`、`compilerPath` 和必要的 `compilerArgs`；`cInsight.compileCommandsDir` 不会替 cpptools 选择数据库。完整的裸机、嵌入式 Linux、sysroot、CMake、Remote 和验证示例见[交叉编译与嵌入式工程配置](cross-compilation.zh-CN.md)。

<a id="troubleshooting"></a>

## 13. 常见问题

### 13.1 状态栏显示结果受限（Limited）

悬停确认是否只有索引进度。如果有警告，单击状态栏选择对应的处理操作或“打开工程诊断”（Open Project Diagnostics）。内置索引模式下，优先查看更新错误和缓存存储状态；若查询结果不完整，再按跳过原因核对文件编码、大小和索引预算。clangd 模式下，优先检查：

1. 是否找到编译数据库。
2. 当前源文件是否有 compile command。
3. 是否有缺失头文件。
4. 后台索引是否仍在进行。

### 13.2 定义（Definition）有结果，但引用（References）或调用者（Callers）不完整

定义常可由当前翻译单元直接获得，而跨文件引用和调用关系更依赖编译数据库与后台索引。等待正在索引（Indexing）完成，并确认当前文件有正确的编译命令。

### 13.3 调用者（Callers）/被调用者（Callees）显示已过期（stale）

已有结果生成后，源码、clangd、索引、配置或编译数据库发生了变化。结果仍可使用，但可能过期。运行显示传入调用（Show Incoming Calls）、显示传出调用（Show Outgoing Calls）或刷新（Refresh）获得新结果。

### 13.4 被调用者（Callees）查询不支持

C Insight 的传出调用层次（Outgoing Call Hierarchy）要求 clangd 20 或更高版本。检查工程诊断（Project Diagnostics）中显示的 clangd 版本和实际可执行文件。

### 13.5 clangd 出现 `SIGSEGV`、`EPIPE` 或连接关闭

先在 **C Insight: clangd** 中向前查找第一条 `Server process exited` 或 clangd 自身错误。`SIGSEGV` 是进程崩溃，紧随其后的 `EPIPE`、流已销毁和 `didOpen failed` 通常只是同一次退出的连锁反应。C Insight 会自动重启四次；短时间第 5 次崩溃后停止并显示失败（Failed），防止崩溃循环。此时保存崩溃前日志，确认实际 clangd 路径/版本和触发文件的编译命令，必要时收集 core/backtrace；处理根因后执行 **C Insight: Restart clangd**。不要仅根据重复的 `didOpen failed` 判断发生了多次独立错误。

### 13.6 与其他 C/C++ 扩展同时启用

同时运行官方 clangd 扩展或微软 C/C++ 扩展，可能产生重复语言提供者和重复索引。C Insight 会过滤会产生全局命令冲突的 clangd execute-command 功能，但仍建议只保留实际需要的语义引擎。

<a id="evidence-and-formats"></a>

## 14. 语义证据与数据格式兼容性

各关系视图提供以下语义证据：

- 引用（References）：分类结论、置信度、稳定规则和来源证据；指针/引用参数副作用、重载运算符、模板和宏来源；证据过滤、分组及版本化导出。
- 调用层次（Call Hierarchy）：调用者（Callers）/被调用者（Callees）精确分支恢复；显式函数指针和成员函数指针调用的语法证据与未解析节点。
- 类型层次（Type Hierarchy）：关系和 clangd 方法证据；类型、声明、路径、深度及 duplicate/cycle 说明；本地过滤搜索和带统计的导出。

兼容性约定：

- 工作区会话（Workspace Session）格式仍为版本 `1`。0.15.0 以前没有逐节点路径的调用层次快照继续按最大已加载深度恢复。
- 通用 Hierarchy JSON 仍为 `schemaVersion: 1`。新增的 `summary`、`kind`、`relationship` 和 `evidence` 均为附加字段；旧的必要字段和边方向未改变。
- 引用 JSON 使用独立的 `c-insight.references` 版本 `1` 格式。
- 类型/包含层次（Type/Include Hierarchy）不写入工作区会话。

<a id="limitations"></a>

## 15. 能力边界与性能基线

### 15.1 当前能力边界

Microsoft 模式的类型层次（Type Hierarchy）、索引进度和 clangd 专用协议证据受公开提供程序 API 限制。若 cpptools 发生 `SIGSEGV`，请将其输出调用栈提交到 Microsoft vscode-cpptools 问题跟踪器；可先使用默认的基于引用（References-based）的调用者（Callers）模式避开已知原生传入调用崩溃路径。

- 支持 Local、WSL、Remote SSH 和直接打开文件夹，但部分相对配置和自动数据库选择以第一个工作区根目录为基准；多根工程应显式选择数据库并核对作用域。
- 代码预览在语法着色上叠加当前引擎提供的符号分类，预览色板与主编辑器的最终颜色可能有差异。
- 静态调用树无法完整解析运行时多态、所有函数指针、宏生成调用和动态分派。
- 引用（References）对跨过程指针目标、完整模板实例化链和编译器宏展开栈保持保守；推断结果会显示证据和置信度。
- clangd 标准索引进度只提供已完成/总数和百分比，不提供当前索引文件名。
- 包含层次（Include Hierarchy）不执行编译器或预处理器；clangd 从 query driver 内部取得但未写入数据库的系统路径、宏生成的 include 和条件编译的真实启用状态可能无法完整还原。

延期功能见[路线图与备忘录](../planning/roadmap.md#deferred-fourth-phase)。

### 15.2 大型工程性能基线

源码仓库提供 `npm run benchmark`，用于运行 10 万条引用（References）分类、2 万节点关系图、1 万节点层级 JSON 导出和 10 万次代码预览（Code Preview）范围滚动。输出为 `c-insight.performance-baseline` 版本 1 的 JSON，包含运行环境、耗时、宽松回归预算、近似堆变化和结果计数。完整命令、缩放和报告落盘方式见随扩展打包的 `docs/validation/performance-baseline.zh-CN.md`。

该基线只验证宿主侧核心模型，不启动 clangd，也不替代 FFmpeg、Remote SSH、磁盘和 VS Code UI 的真实工程验收。

### 15.3 FFmpeg 真实工程验收

源码仓库提供 `npm run acceptance:ffmpeg`，以只读方式检查显式环境变量 `C_INSIGHT_FFMPEG_ROOT` 指定的 FFmpeg 工作副本及其根目录编译数据库；`C_INSIGHT_FFMPEG_CLANGD` 未设置时使用 `clangd-20`。可把可选的第一个命令行参数作为 JSON 报告输出位置。该命令验证初始化、文档符号（Document Symbols）、定义（Definition）、引用（References）、调用层次（Call Hierarchy）方法兼容性和悬停信息（Hover）。详细的第三阶段环境、实测结果及边界见 `docs/validation/third-phase-acceptance.zh-CN.md`。

clangd 对某个 C 函数返回空传出调用（Outgoing Calls）仍可能是合法的保守结果；验收重点是请求成功并返回数组，而不是强制猜测静态目标。

Microsoft 模式的 Extension Host 与真实 FFmpeg 验收命令分别为 `npm run test:e2e:microsoft` 和 `npm run test:e2e:ffmpeg:microsoft`。后者覆盖跨文件代码预览（Code Preview）、基于引用（References-based）的调用者（Callers）、原生被调用者（Callees）、固定（Pin）/取消固定（Unpin）、懒加载、缓存和资源证据；完整环境、结果及公开 API 边界见 `docs/validation/microsoft-engine-acceptance.zh-CN.md`。

所有 Extension Host 测试都使用进程级隔离的临时用户数据与扩展目录，因此可以在日常 VS Code 已打开时运行，不会读取或改写用户配置，也不会与现有窗口竞争实例锁。第三阶段最终复验结果见 `docs/validation/third-phase-acceptance.zh-CN.md`。

<a id="reference-matrices"></a>

## 16. 功能与状态参考

### 16.1 功能与视图矩阵

| 功能/视图 | 数据来源 | 自动更新 | 固定（Pin）/锁定（Lock） | 搜索 | 展开 | 导出 | 代码预览（Code Preview） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 上下文（Context） | 当前分析引擎的定义（Definition）、声明（Declaration）、悬停信息（Hover） | 可见且 Follow Cursor 启用时 | 独立固定 | — | — | — | 自动更新；位置节点单击预览、双击打开 |
| 代码预览 | 文档源码、TextMate 语法或 VS Code 语义令牌（Semantic Tokens） | 跟随上下文或显式选择 | 独立锁定 | 单击符号继续定义 | 双向滚动加载源码 | 复制代码/路径 | 本视图 |
| 引用（References） | 当前分析引擎的引用、Highlight、Signature 与证据化语法分类 | 仅窗口可见时查询详情 | 独立固定 | 文本、置信度、证据来源 | 分页；按类型、证据、置信度等分组 | 自描述 Text、版本化 JSON、列表 | 单击预览；双击打开 |
| 调用者（Callers） | clangd 传入调用层次（Incoming Call Hierarchy）；Microsoft 模式默认使用基于引用（References-based）的近似结果 | 仅窗口可见时查询 | 与被调用者（Callees）共用固定 | 已加载节点搜索、调用者路径（Caller Path） | 懒加载、按深度展开 | Text、JSON、Mermaid | 单击预览；双击打开 |
| 被调用者 | 当前分析引擎的传出调用层次（Outgoing Call Hierarchy） | 仅窗口可见时查询 | 与调用者共用固定 | 已加载节点搜索、被调用者路径（Callee Path） | 懒加载、按深度展开 | Text、JSON、Mermaid | 单击定义/调用点预览；双击打开 |
| 导航历史（Navigation History） | 所有显式/预览导航事件 | 导航时写入 | — | 来源过滤 | — | — | 单击恢复预览；双击打开 |
| 书签（Bookmarks） | 用户保存的位置与标识符 | 文档修改后尝试重定位 | — | 支持 | 分组 | JSON 导入/导出 | 单击预览；双击打开 |
| 符号搜索（Symbol Search） | 当前分析引擎的工作区符号（Workspace Symbols） | 显式查询 | — | 查询文本与类型过滤 | 分组 | — | 单击预览；双击打开 |
| 文档符号（Document Symbols） | 当前分析引擎的文档符号 | 窗口可见且活动文档变化时 | 独立锁定自动定位，数据和高亮仍更新 | 常驻名称子串筛选，包含折叠子项 | 保留层级，支持同层位置/名称/类型排序 | — | 单击预览；双击打开 |
| 工程文件（Project Files） | 工作区文件枚举 | 可见时同步文件事件；离焦跟随活动文件 | 独立锁定自动清空与滚动 | 常驻名称/路径子串筛选 | 平铺；三种排序 | — | 单击文本预览；双击打开 |
| 组合视图（Combined View） | 复用现有功能结果 | 合并各实例的可见需求 | 沿用对应功能；悬停开关独立 | 沿用对应功能，树局部筛选独立 | 树局部展开独立 | 沿用对应功能 | 共用预览目标，各自保留滚动 |
| 工程诊断（Project Diagnostics） | 引擎/提供程序状态、索引、数据库、编译命令和 Language diagnostics | 状态或活动文件变化时 | — | — | 诊断分组 | Text、JSON、剪贴板 | 源码诊断单击预览；双击打开 |
| 父类型（Supertypes）/子类型（Subtypes） | clangd 类型层次（Type Hierarchy）与关系证据 | 显式触发 | — | 按类型/关系过滤已加载节点，显示深度和路径 | 懒加载、按深度展开 | 含统计 Text/JSON/Mermaid | 单击预览；双击打开 |
| 包含文件（Includes）/被包含关系（Included By） | 源码解析、编译命令 Include 路径、反向索引 | 显式触发；文件变化增量失效 | — | 已加载节点搜索 | 懒加载、按深度展开 | Text、JSON、Mermaid | 单击/双击关系行；右键打开目标 |
| 关系图（Relationship Graph） | Call、Type、Include 与定义关系仓库 | 只在显式扩展时查询 | 面板生命周期 | 已加载图搜索 | 多关系、有界扩展 | Text、JSON、Mermaid | 单击预览；双击打开 |

`—` 表示该能力不适用于对应窗口。

### 16.2 状态保存位置

| 状态 | 保存位置 | 作用域 | 重启后 |
| --- | --- | --- | --- |
| 组合名称、功能顺序、方向和比例 | 用户设置（application） | 跨工程 | 保留布局定义；外部停靠位置由 VS Code 保存 |
| 引用（References）、符号搜索（Symbol Search）分组和书签排序 | VS Code Workspace Settings | 当前文件夹或 `.code-workspace` | 保留 |
| 书签（Bookmarks）内容、标签和分组 | VS Code `workspaceState` | 当前工作区 | 保留 |
| 导航历史（Navigation History）、代码预览（Code Preview）、引用搜索状态、调用层次（Call Hierarchy）、打开的关系图（Graph） | C Insight 工作区会话（Workspace Session）快照 | 当前工作区 | 按会话（Session）配置恢复 |
| 代码预览各目标滚动位置 | 扩展进程内有界 LRU | 当前窗口运行期 | 不跨重启 |
| 上下文（Context）、引用、调用者（Callers）/被调用者（Callees）固定（Pin） | 扩展进程内状态 | 当前窗口运行期 | 不保留 |
| 代码预览锁定（Lock） | 工作区会话快照 | 当前工作区 | 启用恢复时保留 |
| 类型/包含层次（Type/Include Hierarchy）根和展开状态 | 扩展进程内状态 | 当前窗口运行期 | 不恢复 |
| 工程文件清单和筛选文字 | 当前视图内存 | 当前窗口运行期 | 不恢复；显示时重新枚举 |
| 工程文件锁定状态 | 扩展进程内状态 | 当前窗口运行期 | 不恢复；默认未锁定 |
| 关系图（Relationship Graph）画布状态 | 关系图（Graph）会话快照 | 当前工作区 | 仅退出时面板仍打开才恢复 |

### 16.3 配置变更的生效方式

| 配置类别 | 生效方式 |
| --- | --- |
| `cInsight.clangd.*`、`compileCommandsDir`、`fallbackFlags`、`backgroundIndex` | 重启 clangd，相关结果标记已过期（stale）并清理相应缓存 |
| `cInsight.codePreview.colorScheme`、`cInsight.codePreview.tokenColors` | 只更新可见预览的样式；保留语义令牌缓存、滚动、锁定及历史，不发起新语义查询 |
| 其他 `cInsight.codePreview.*` | 清除语义令牌缓存并重新渲染当前预览；滚动容量对后续记录生效 |
| `cInsight.analysis.*` | 下一次语义请求进入调度器时更新总并发和后台并发上限 |
| `cInsight.references.*` | 下次查询/分组/分页时生效；分组立即刷新当前树 |
| `cInsight.export.*` | 下一次批量输出或文件导出时生效；不会改变当前已加载的树或图 |
| `cInsight.callHierarchy.*` | 清除调用请求缓存、标记结果已过期，并在后续查询或展开时生效 |
| `cInsight.typeHierarchy.*` | 清除类型请求缓存并标记结果已过期 |
| `cInsight.includeHierarchy.*` | 使 Include 仓库失效；后续显式查询重新解析或建立索引 |
| `cInsight.relationshipGraph.*` | 当前图标记已过期；后续显式扩展和重新打开的 Call/Type/Include/混合图使用新布局、系统头与资源限制 |
| `cInsight.session.*` | 后续自动保存和下次恢复生效；关闭 Restore 会停止新的自动保存 |
| `cInsight.diagnostics.reportRedaction` | 下一次复制或导出报告时生效，不修改当前诊断树 |
| 导航历史（History）、书签（Bookmarks）、符号搜索（Symbol Search）配置 | 对当前模型立即重新排序、过滤、分组或裁剪 |
| `cInsight.projectFiles.*`、`files.exclude` | 排序/活动标记立即应用；数量上限和文件排除变化在视图可见时重扫，隐藏时延后 |

<!-- GENERATED COMMAND REFERENCE START -->

<a id="command-reference"></a>

## 17. 完整命令参考

本节由 `package.json` 自动生成。表中列出命令面板、标题栏、编辑器右键菜单、树节点右键菜单和默认快捷键入口。命令面板和菜单按当前引擎及视图状态显示；隐藏的兼容命令仍可供已有快捷键调用。

| 命令 | Command ID | 入口 |
| --- | --- | --- |
| 入门指南 | `cInsight.gettingStarted` | 命令面板 |
| 打开用户手册 | `cInsight.openUserGuide` | 命令面板 |
| 选择分析引擎… | `cInsight.selectEngine` | 命令面板 |
| 检查工程配置 | `cInsight.setup` | 命令面板 |
| 打开视图… | `cInsight.openView` | 命令面板；编辑器右键菜单 |
| 创建组合视图 | `cInsight.combinedViews.create` | 命令面板 |
| 管理组合视图 | `cInsight.combinedViews.manage` | 命令面板；视图标题栏 |
| 关于 | `cInsight.about` | 命令面板 |
| 显示关系图 | `cInsight.relationshipGraph.show` | 命令面板；编辑器右键菜单 |
| 显示文件关系图 | `cInsight.relationshipGraph.showFile` | 命令面板；编辑器右键菜单 |
| 将关系图导出为文本 | `cInsight.relationshipGraph.exportText` | 命令面板 |
| 将关系图导出为 JSON | `cInsight.relationshipGraph.exportJson` | 命令面板 |
| 将关系图导出为 Mermaid | `cInsight.relationshipGraph.exportMermaid` | 命令面板 |
| 转到定义 | `cInsight.goToDefinition` | 命令面板；编辑器右键菜单 → C Insight：符号导航；快捷键 `f12` |
| 查找所有引用 | `cInsight.findReferences` | 命令面板；编辑器右键菜单 → C Insight：符号导航；快捷键 `shift+f12` |
| 显示传入调用 | `cInsight.showIncomingCalls` | 命令面板；编辑器右键菜单 → C Insight：符号导航；调用者标题栏 |
| 查询宏展开后函数的调用者 | `cInsight.callers.showExpandedTarget` | 命令面板；调用者标题栏；树节点右键菜单 |
| 显示传出调用 | `cInsight.showOutgoingCalls` | 命令面板；编辑器右键菜单 → C Insight：符号导航；被调用者标题栏 |
| 固定上下文 | `cInsight.pinContext` | 命令面板；上下文标题栏 |
| 取消固定上下文 | `cInsight.unpinContext` | 命令面板；上下文标题栏 |
| 固定引用 | `cInsight.pinReferences` | 命令面板；引用标题栏 |
| 取消固定引用 | `cInsight.unpinReferences` | 命令面板；引用标题栏 |
| 固定调用者和被调用者 | `cInsight.pinCallHierarchy` | 命令面板；调用者标题栏；被调用者标题栏 |
| 取消固定调用者和被调用者 | `cInsight.unpinCallHierarchy` | 命令面板；调用者标题栏；被调用者标题栏 |
| 刷新 | `cInsight.refresh` | 命令面板；视图标题栏；文档符号标题栏 |
| 重启 clangd | `cInsight.restartClangd` | 命令面板；工程诊断标题栏 |
| 恢复提供程序设置 | `cInsight.restoreProviderSettings` | 命令面板 |
| 刷新工程诊断 | `cInsight.diagnostics.refresh` | 命令面板；工程诊断标题栏 |
| 打开工程诊断 | `cInsight.openProjectDiagnostics` | 命令面板 |
| 显示 clangd 日志 | `cInsight.diagnostics.showClangdLog` | 命令面板；工程诊断标题栏 |
| 复制工程诊断报告 | `cInsight.diagnostics.copyReport` | 命令面板；工程诊断标题栏 |
| 将工程诊断导出为文本 | `cInsight.diagnostics.exportText` | 命令面板 |
| 将工程诊断导出为 JSON | `cInsight.diagnostics.exportJson` | 命令面板；工程诊断标题栏 |
| 重启后台索引 | `cInsight.index.refresh` | 兼容命令（隐藏） |
| 更新内置索引 | `cInsight.builtin.updateIndex` | 命令面板；工程诊断标题栏 |
| 强制重建内置索引… | `cInsight.builtin.rebuildIndex` | 命令面板；工程诊断标题栏 |
| 选择编译数据库 | `cInsight.diagnostics.selectCompilationDatabase` | 命令面板；工程诊断标题栏 |
| 使用自动检测编译数据库 | `cInsight.diagnostics.clearCompilationDatabase` | 命令面板 |
| 打开位置 | `cInsight.openLocation` | 命令面板；树节点右键菜单 |
| 搜索工作区符号 | `cInsight.searchSymbols` | 命令面板；符号搜索标题栏 |
| 刷新工作区符号搜索 | `cInsight.symbolSearch.refresh` | 命令面板；符号搜索标题栏 |
| 清除工作区符号搜索 | `cInsight.symbolSearch.clear` | 命令面板；符号搜索标题栏 |
| 分组工作区符号 | `cInsight.symbolSearch.groupBy` | 命令面板；符号搜索标题栏 |
| 筛选工作区符号类型 | `cInsight.symbolSearch.filterKinds` | 命令面板；符号搜索标题栏 |
| 筛选导航历史 | `cInsight.history.filter` | 命令面板；导航历史标题栏 |
| 清除导航历史 | `cInsight.history.clear` | 命令面板；导航历史标题栏 |
| 为以下符号添加书签：当前符号 | `cInsight.bookmarks.addCurrent` | 命令面板；编辑器右键菜单；书签标题栏 |
| 添加书签 | `cInsight.bookmarks.add` | 命令面板；树节点右键菜单 |
| 重命名书签 | `cInsight.bookmarks.rename` | 命令面板；树节点右键菜单 |
| 更改书签分组 | `cInsight.bookmarks.changeGroup` | 命令面板；树节点右键菜单 |
| 删除书签 | `cInsight.bookmarks.delete` | 命令面板；树节点右键菜单 |
| 刷新书签 | `cInsight.bookmarks.refresh` | 命令面板；书签标题栏 |
| 筛选书签 | `cInsight.bookmarks.search` | 命令面板；书签标题栏 |
| 清除书签筛选 | `cInsight.bookmarks.clearSearch` | 命令面板；书签标题栏 |
| 排序书签 | `cInsight.bookmarks.sort` | 命令面板；书签标题栏 |
| 导入书签 | `cInsight.bookmarks.import` | 命令面板；书签标题栏 |
| 导出书签 | `cInsight.bookmarks.export` | 命令面板；书签标题栏；树节点右键菜单 |
| 重命名或合并书签分组 | `cInsight.bookmarks.renameGroup` | 命令面板；树节点右键菜单 |
| 删除书签分组 | `cInsight.bookmarks.deleteGroup` | 命令面板；树节点右键菜单 |
| 恢复上一次工作区会话 | `cInsight.session.restore` | 命令面板 |
| 清除已保存的工作区会话 | `cInsight.session.clear` | 命令面板 |
| 筛选引用 | `cInsight.references.search` | 命令面板；引用标题栏 |
| 清除引用筛选 | `cInsight.references.clearSearch` | 命令面板 |
| 更改引用分组方式 | `cInsight.references.groupBy` | 命令面板；引用标题栏 |
| 更改引用范围 | `cInsight.references.scope` | 命令面板；引用标题栏 |
| 按可信度或证据筛选引用 | `cInsight.references.filterEvidence` | 命令面板；引用标题栏 |
| 加载更多引用 | `cInsight.references.loadMore` | 命令面板 |
| 显示全部引用 | `cInsight.references.showAll` | 命令面板 |
| 复制引用 | `cInsight.references.copy` | 命令面板；树节点右键菜单 |
| 复制全部引用 | `cInsight.references.copyAll` | 命令面板 |
| 将引用导出为文本 | `cInsight.references.exportText` | 命令面板 |
| 将引用导出为 JSON | `cInsight.references.exportJson` | 命令面板 |
| 打开编辑器中的引用列表 | `cInsight.references.openList` | 命令面板 |
| 展开所有引用分组 | `cInsight.references.expandAll` | 命令面板 |
| 折叠所有引用分组 | `cInsight.references.collapseAll` | 命令面板 |
| 切换调用者布局（纵向列表 / 横向分叉树） | `cInsight.callers.toggleLayout` | 命令面板；调用者标题栏 |
| 切换被调用者布局（纵向列表 / 横向分叉树） | `cInsight.callees.toggleLayout` | 命令面板；被调用者标题栏 |
| 按深度展开调用者 | `cInsight.callers.expandToDepth` | 命令面板；调用者标题栏 |
| 按深度展开被调用者 | `cInsight.callees.expandToDepth` | 命令面板；被调用者标题栏 |
| 停止调用层次展开 | `cInsight.callHierarchy.stopExpansion` | 命令面板；调用者标题栏；被调用者标题栏 |
| 搜索已加载的调用者 | `cInsight.callers.search` | 命令面板；调用者标题栏 |
| 搜索已加载的被调用者 | `cInsight.callees.search` | 命令面板；被调用者标题栏 |
| 将调用者导出为文本 | `cInsight.callers.exportText` | 命令面板；调用者标题栏 |
| 将调用者导出为 JSON | `cInsight.callers.exportJson` | 命令面板；调用者标题栏 |
| 将被调用者导出为文本 | `cInsight.callees.exportText` | 命令面板；被调用者标题栏 |
| 将被调用者导出为 JSON | `cInsight.callees.exportJson` | 命令面板；被调用者标题栏 |
| 查找调用者路径 | `cInsight.callers.findPath` | 命令面板；调用者标题栏 |
| 查找被调用者路径 | `cInsight.callees.findPath` | 命令面板；被调用者标题栏 |
| 将调用者导出为 Mermaid | `cInsight.callers.exportMermaid` | 命令面板；调用者标题栏 |
| 将被调用者导出为 Mermaid | `cInsight.callees.exportMermaid` | 命令面板；被调用者标题栏 |
| 显示父类型 | `cInsight.typeHierarchy.showSupertypes` | 命令面板；编辑器右键菜单 → C Insight：符号导航；父类型标题栏 |
| 显示子类型 | `cInsight.typeHierarchy.showSubtypes` | 命令面板；编辑器右键菜单 → C Insight：符号导航；子类型标题栏 |
| 按深度展开父类型 | `cInsight.supertypes.expandToDepth` | 命令面板；父类型标题栏 |
| 按深度展开子类型 | `cInsight.subtypes.expandToDepth` | 命令面板；子类型标题栏 |
| 停止类型层次展开 | `cInsight.typeHierarchy.stopExpansion` | 命令面板；父类型标题栏 |
| 搜索已加载的父类型 | `cInsight.supertypes.search` | 命令面板；父类型标题栏 |
| 搜索已加载的子类型 | `cInsight.subtypes.search` | 命令面板；子类型标题栏 |
| 将父类型导出为文本 | `cInsight.supertypes.exportText` | 命令面板；父类型标题栏 |
| 将父类型导出为 JSON | `cInsight.supertypes.exportJson` | 命令面板；父类型标题栏 |
| 将父类型导出为 Mermaid | `cInsight.supertypes.exportMermaid` | 命令面板；父类型标题栏 |
| 将子类型导出为文本 | `cInsight.subtypes.exportText` | 命令面板；子类型标题栏 |
| 将子类型导出为 JSON | `cInsight.subtypes.exportJson` | 命令面板；子类型标题栏 |
| 将子类型导出为 Mermaid | `cInsight.subtypes.exportMermaid` | 命令面板；子类型标题栏 |
| 显示包含文件 | `cInsight.includeHierarchy.showIncludes` | 命令面板；编辑器右键菜单；包含文件标题栏 |
| 显示被包含关系 | `cInsight.includeHierarchy.showIncludedBy` | 命令面板；编辑器右键菜单；被包含关系标题栏 |
| 按深度展开包含文件 | `cInsight.includes.expandToDepth` | 命令面板；包含文件标题栏 |
| 按深度展开被包含关系 | `cInsight.includedBy.expandToDepth` | 命令面板；被包含关系标题栏 |
| 停止包含文件展开 | `cInsight.includes.stopExpansion` | 命令面板；包含文件标题栏 |
| 停止被包含关系展开 | `cInsight.includedBy.stopExpansion` | 命令面板；被包含关系标题栏 |
| 搜索已加载的包含文件 | `cInsight.includes.search` | 命令面板；包含文件标题栏 |
| 搜索已加载的被包含关系 | `cInsight.includedBy.search` | 命令面板；被包含关系标题栏 |
| 将包含文件导出为文本 | `cInsight.includes.exportText` | 命令面板；包含文件标题栏 |
| 将包含文件导出为 JSON | `cInsight.includes.exportJson` | 命令面板；包含文件标题栏 |
| 将包含文件导出为 Mermaid | `cInsight.includes.exportMermaid` | 命令面板；包含文件标题栏 |
| 将被包含关系导出为文本 | `cInsight.includedBy.exportText` | 命令面板；被包含关系标题栏 |
| 将被包含关系导出为 JSON | `cInsight.includedBy.exportJson` | 命令面板；被包含关系标题栏 |
| 将被包含关系导出为 Mermaid | `cInsight.includedBy.exportMermaid` | 命令面板；被包含关系标题栏 |
| 文档符号排序 | `cInsight.documentSymbols.sort` | 命令面板；文档符号标题栏 |
| 锁定文档符号自动定位 | `cInsight.documentSymbols.lock` | 命令面板；文档符号标题栏 |
| 解锁文档符号自动定位 | `cInsight.documentSymbols.unlock` | 命令面板；文档符号标题栏 |
| 刷新工程文件 | `cInsight.projectFiles.refresh` | 命令面板；工程文件标题栏 |
| 工程文件排序 | `cInsight.projectFiles.sort` | 命令面板；工程文件标题栏 |
| 锁定工程文件自动定位 | `cInsight.projectFiles.lock` | 命令面板；工程文件标题栏 |
| 解锁工程文件自动定位 | `cInsight.projectFiles.unlock` | 命令面板；工程文件标题栏 |
| 搜索文本… | `cInsight.searchText` | 命令面板 |
| 执行文本搜索 | `cInsight.textSearch.run` | 命令面板；搜索与替换标题栏 |
| 取消文本搜索 | `cInsight.textSearch.cancel` | 命令面板；搜索与替换标题栏 |
| 打开结果窗口 | `cInsight.textSearch.openResults` | 命令面板 |

<!-- GENERATED COMMAND REFERENCE END -->
