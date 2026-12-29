# C Insight 中文开发者手册

本文面向准备阅读、修改、测试或发布 C Insight 的开发者，内容与 `0.25.17` 源码结构对应。公开仓库为 `https://github.com/H9elix/c-insight`。用户操作和配置参数请查看 `docs/user/user-guide.zh-CN.md`；交叉工具链边界请查看 `docs/user/cross-compilation.zh-CN.md`；历史规划与延期事项请查看 `docs/planning/roadmap.md`。完整分类见 `docs/README.md`。

## 1. 技术栈与运行边界

C Insight 是 TypeScript 编写的 VS Code 扩展，生产入口为 `src/extension.ts`，通过 esbuild 打包为 `dist/extension.js`，解析和搜索使用独立工作线程。它支持三种分析后端：

- **clangd**：扩展自行启动一个 clangd 进程，通过 `vscode-languageclient` 直接发送 LSP 请求，并将标准语言能力注册给 VS Code。
- **Microsoft C/C++ language service (cpptools)**：不启动或控制 cpptools 进程，而是调用 VS Code 公开的定义（Definition）、引用（References）、调用层次（Call Hierarchy）等提供程序（Provider） API。
- **内置索引**：使用随包提供的 WASM 运行库和 C/C++ 语法，在工作线程维护源码关系及项目内快照；不调用外部语言提供程序，语法关系与编译语义有明确区别。

扩展不会运行 CMake、编译器或工程构建命令。工作区不受信任时不得启动 clangd。包含层次（Include Hierarchy）只读取源码、编译数据库和工作区文件。

交叉编译工程仍由宿主机上的 clangd 解析：`compile_commands.json` 提供每个翻译单元的真实交叉编译参数，`cInsight.compileCommandsDir` 只选择数据库目录，`cInsight.clangd.arguments` 中的 `--query-driver` 只允许 clangd 查询受信任的编译器驱动。C Insight 不执行编译数据库中的命令，也不自行探测 sysroot；但 clangd 获准后可能执行匹配的 query driver。Microsoft 模式下，`cInsight.compileCommandsDir` 不会替 cpptools 配置数据库，工程还需通过 `c_cpp_properties.json` 或其配置提供程序配置 Microsoft IntelliSense。

核心依赖方向如下：

```text
VS Code 事件/命令
       │
       ▼
Controller / Explorer / View
       │
       ▼
Repository（缓存、懒加载、方向状态）
       │
       ▼
AnalysisService（调度、计时、统一结果）
       │
       ├── ClangdManager → NavigationLanguageClient → clangd
       ├── MicrosoftSemanticProvider → VS Code Provider API → cpptools
       └── BuiltinService → Worker → Tree-sitter WASM / BuiltinIndex
```

纯数据规则应尽量放在模型（Model）或 `src/utils` 中，不依赖 `vscode`，以便单元测试。浏览器/提供程序（Explorer/Provider）负责 VS Code 状态和交互；仓库（Repository）负责可复用语义请求、缓存及原始协议对象。不要让 Webview 直接读取文件或请求语言服务。

## 2. 从激活到一次查询

1. `activate()` 创建输出通道、分析服务、仓库（Repository）、浏览器（Explorer）、视图（View）和诊断组件。
2. `engineSelection.ts` 检查显式设置和既往使用记录。`runtimeInitialization.ts` 发布初始上下文键（Context Keys）。首次选择前不启动 clangd，不保存空会话；用户选择引擎并重新加载窗口后启动对应引擎。
3. `ViewLifecycle` 注册共享结果树和代码预览（Code Preview） Webview，记录实时可见性；接入、布局边界与回归范围见[自绘结果树交互与维护](custom-result-trees.zh-CN.md)。
4. `ContextController` 监听活动编辑器和光标，经过防抖后根据可见窗口生成查询需求。
5. `AnalysisService` 将请求交给 `RequestScheduler`，然后路由至 clangd、Microsoft 提供程序（Provider）或内置索引，并统一转换位置、符号和调用节点。
6. 返回结果携带查询 generation；过期 generation 的结果被丢弃，不能覆盖新光标。
7. `ViewRegistry` 将上下文、文档符号（Document Symbols）和调用关系分发给各自状态所有者；代码预览、引用（References）、调用者（Callers）/被调用者（Callees）分别执行自己的固定（Pin）/锁定（Lock）更新策略。

手动命令不受窗口可见性门控；自动光标查询必须按实际可见窗口按需执行。新增后台查询时，应同时考虑取消、generation、优先级、隐藏窗口和已过期（stale）状态。

## 3. 根目录文件

| 文件 | 职责 |
| --- | --- |
| `package.json` | 扩展清单、命令/菜单/视图/配置贡献、激活事件、依赖、版本和 npm 脚本。用户可见配置的默认值以此为准。 |
| `package.nls.json` | 扩展清单英文文本。 |
| `package.nls.zh-cn.json` | 扩展清单简体中文文本，键必须与英文文件同步。 |
| `package-lock.json` | npm 依赖锁定；版本发布时根包版本应与 `package.json` 一致。 |
| `tsconfig.json` | TypeScript 编译选项和 `src`/`test` 输出规则。 |
| `eslint.config.mjs` | TypeScript ESLint 规则。 |
| `README.md` | GitHub 与 VS Code Marketplace 使用的英文产品首页、核心工作流、安装和文档入口。 |
| `README.zh-CN.md` | 与英文产品首页结构和能力边界保持同步的简体中文 README。 |
| `CHANGELOG.md` | 每个发布版本的用户可感知改动。 |
| `CONTRIBUTING.md` | 贡献流程和基本质量要求。 |
| `SECURITY.md` | 漏洞报告渠道和安全边界。 |
| `PRIVACY.md` | 数据读取、网络和遥测说明。 |
| `THIRD_PARTY_NOTICES.md` | 从生产依赖树生成并由质量门检查的第三方许可证声明。 |
| `LICENSE` | MIT 许可证。 |
| `.github/` | GitHub Actions、Dependabot、Issue 表单和 Pull Request 模板。 |
| `.github/readme-assets/` | 英文和简体中文 README 共用的压缩产品截图与动图；原始录屏保存在被忽略的 `.cache/` 中，不进入版本库或 VSIX。 |
| `docs/releases/v<version>.md` | 与 GitHub Release 正文一致的版本化中英双语发布说明；版本提升时必须同步新增。 |
| `.gitattributes` | 跨平台文本换行和二进制文件规则。 |
| `media/c-insight.svg` | Activity Bar 容器图标。 |
| `media/c-insight.png` | VS Code Marketplace 与扩展管理界面使用的 256×256 PNG 产品图标。 |
| `media/icon-candidates/` | 产品图标设计候选与原始素材；不进入 VSIX，运行时也不会读取。 |

`dist/`、`.vscode-test/` 和 `*.vsix` 是构建或测试产物，不是源代码。不要手工修改 `dist/extension.js`。

## 4. `src` 源码目录

### 4.1 激活、配置与公共类型

| 文件 | 管理的功能 |
| --- | --- |
| `src/extension.ts` | 扩展组合根；构造服务、连接事件、恢复工作区会话（Workspace Session）、注册命令与配置监听，并实现 `activate/deactivate`。这里不应继续堆积具体业务规则。 |
| `src/activation/runtimeInitialization.ts` | 初始上下文键（Context Keys）、分析引擎启动以及首次提供程序（Provider）状态处理。 |
| `src/activation/engineSelection.ts` | 首次引擎选择、可用性探测、工作区或用户设置写入、重新加载提示去重。 |
| `src/configuration/configuration.ts` | 读取 C Insight 配置、默认值转换和 C/C++ 文档判断。新增配置需先更新 manifest，再在这里提供类型化读取。 |
| `src/configuration/guidedSetting.ts` | 引导与诊断的保存范围选择、修改影响、写入及实际值复核、设置文件入口。引擎重载和索引更新由各模块管理。 |
| `src/configuration/editorColorRules.ts`、`editorColorSettings.ts`、`editorColorSync.ts` | 将预览色板映射到 C/C++ 语义选择器和 TextMate 作用域。按选择器和具名语法规则合并所选 JSONC。`workspaceState` 记录目标及恢复依据；`globalState` 存储用户规则的原始备份和接管标识，旧工程不能撤销新工程的写入。控制器负责确认、合并配置变化、写入前检查文档版本和关闭恢复。 |
| `src/models/types.ts` | 跨模块共享的基础类型：引擎状态、位置、符号上下文、调用节点和视图更新意图。 |
| `src/ids.ts` | 从 `package.json` 生成的命令、视图、内部命令和上下文 Key 常量。必须运行生成脚本，不应手工编辑。 |

### 4.2 分析引擎层 `src/analysis`

| 文件 | 管理的功能 |
| --- | --- |
| `analysisEngine.ts` | `clangd`/`microsoft` 引擎类型和当前配置读取。 |
| `analysisService.ts` | 所有语义查询的统一入口；负责引擎路由、请求调度、取消、结果标准化、请求计时和错误类型。UI 不应绕过它直接调用语言服务。 |
| `requestScheduler.ts` | interactive/normal/background 优先级、总并发、后台并发、同键合并、排队取消和统计。 |
| `microsoftSemanticProvider.ts` | 将 VS Code 公开命令/提供程序（Provider）结果适配为内部类型；管理提供程序激活等待与不可用错误。 |
| `microsoftProviderStatus.ts` | 获取当前 cpptools 可用性，并在配置冲突时采用失败关闭（fail closed）策略。 |
| `microsoftProviderStatusModel.ts` | 纯状态判定：扩展缺失、未激活、IntelliSense disabled、提供程序冲突或可用。 |
| `providerConflictModel.ts` | 已知 clangd/cpptools 提供程序冲突识别和扩展 ID 常量。 |
| `enginePresentation.ts` | 引擎正式名称、状态栏和编译数据库变更操作的展示文案模型。 |

新增一种引擎时，优先扩展 `AnalysisService` 的稳定接口，而不是在每个 Explorer 中添加引擎分支。引擎不支持的能力应显式抛出 `UnsupportedEngineFeatureError`，不能返回伪造的空结果。

### 4.2.1 内置源码索引 `src/builtin`

`index.ts` 对成员链逐层合并重复的类型查找，别名按已访问的最短深度剪枝，保留不同源码位置的候选。`queryGuard.ts` 按访问量对每个语义标记及整次请求分别计费，`semanticTokens.ts` 只跳过独立超限的标记。`heapProtection.ts` 检查 V8 剩余堆空间，在安全点释放可重算的缓存或中止操作。`indexWorker.ts` 将保护原因、操作名与最近一次堆采样交给 `builtinService.ts`；`projectSetup.ts` 提供警告处理和手动重启入口。重启时保留代次计数，重新验证工作区快照及建库许可。

`editorIntegration.ts` 监听扩展、设置和工作区变化，在外部语言服务活跃时注销原生提供程序；`editorProviders.ts` 将导航、高亮、符号、调用与补全适配到 VS Code API。请求直接进入 `AnalysisService`，不通过原生查询命令回调自己。注册代次、文档版本和取消令牌共同决定结果能否返回。原生调用节点以弱映射保留原始节点和源码指纹。

`completion.ts` 在新增、移除和替换文件时维护工程名称前缀桶，按作用域筛选候选。`parser.ts` 从当前语法树提取补全位置和成员链，`index.ts` 按声明类型查找成员。语法树被淘汰时，工作线程按需请求一次当前文档文本，不重建工程。`suite/builtinEditor.ts` 检查原生调用、当前文档高亮、未保存补全与提供程序暂停和恢复。

`indexConsent.ts` 按有序根目录 URI 的散列值在 `workspaceState` 保存建立许可或静默选择。首次打开源码或请求分析时检查兼容快照。已有建立许可的工程按需共享一次快照探测，许可允许复用，不代替重建确认。无可用快照时，`needsRebuild` 使通知、状态栏、工程诊断和视图切换到等待重建的状态。等待许可期间，`builtinService.ts` 只允许通过 `documentOutline` 提取当前文档符号，普通刷新和恢复会话不能触发工程索引。显式更新或确认强制重建后解除限制，首次建立完成后恢复可见视图的按需查询。已有索引的后台更新保持浏览结果不变。

`model.ts` 定义可序列化模型，`parser.ts` 提取语法和位置，`codec.ts` 使用文件级字符串表及数值数组压缩模型。`index.ts` 按名称、文件维护符号及出现点分桶，更新时只替换该文件贡献，聚合统计增减维护；跨文件绑定结果缓存随模型替换失效。`builtinService.ts` 负责 VS Code 文件发现、缓冲区、取消和线程生命周期；`changeJournal.ts` 合并文件通知、隔离已取批次和后来事件，配置/根变化用代次取消旧发现结果。首次、显式刷新和必要回退完整核对，普通保存限定到变化路径并保留 VS Code 排除规则，通知积压超过 10,000 路径时回退完整核对。

`addOccurrences()` 将同一文件内某个名称的唯一出现点直接存为 `file.occurrences` 的下标，第二次出现时才建立数组，按源码顺序追加，建表结束时收紧扩容过的数组。`occurrencesOf()` 统一读取两种表示，区分下标 `0` 与不存在的记录。该查找表只驻留在查询线程，加载快照时从文件模型重建。

`add()` 按声明顺序收集文件内的同名符号。单个符号使用单元素数组，多个符号在收集结束后按实际长度复制一次。`fileNames` 和 `names` 共享同一份只读数组，分别服务于作用域查找和跨文件查询。替换文件时，两个方向的查找表及按名称合并的缓存一起失效。

查询线程的 V8 老生代上限由 `queryHeapLimitMiB()` 在启动时确定。预算生效值改变后，`builtinService.ts` 在完整核对前比较所需上限与运行线程的上限。仅在原范围已失效且需要扩容时，通知旧线程取消待写快照、等待在途写入清理，再终止并按最新预算创建线程。并发调用共享初始化任务，`generation` 和 `skipRevision` 延续编号；清空已发送的文档版本，下一次查询重新发送未保存内容。调低预算仍按新预算限制模型大小，但不缩减当前线程的堆上限。DEBUG 日志中的 `worker started` 和 `worker resize` 可核对预算与堆上限。

`indexWorker.ts` 持有已提交模型、查询索引和覆盖层，同步任务串行，但查询及范围失效绕过构建队列。`sourceBuilder.ts` 以同一打包入口的角色模式启动独立构建线程，按文件准备磁盘元数据及紧凑模型；仅传递必要元数据，不向构建线程复制已有索引，每次等待一个文件回复以形成背压。小批次只暂存变化贡献并在一个同步提交段更新；超过 32 个变化条目时分段建立暂存索引表，约每 4 ms 让出循环，未变模型共享引用。提交前检查范围代次，脏覆盖层优先；准备失败保留原索引和账本。`generation`、`available`、`updating`、`updateError` 区分可用性与更新；提交事件只使调用查询缓存失效，不触发视图查询或重绘。`BuiltinService.whenIdle()` 等待核对完成，`refresh()` 强制完整核对；普通请求有可用代次时后台调度，无可用代次时等待首份有效提交。

调用树的 `childrenRevision` 仅在实际展开时比较已加载代次；`ResultTreeModel` 的展开入口调用提供程序 `prepareExpansion()`，描述重绘和折叠不使缓存失效。内置索引分支保留加载器，跨代次展开重新查询；重新加载前按分支贡献释放子树节点数和名称引用计数，避免反复展开耗尽预算或制造错误的重复标记。其他引擎仍使用原有一次加载策略。

`refresh()` 与 `rebuild()` 共享显式维护调度：同代次重复请求合并，重建在进行中批次后执行，期间更新请求共享重建任务；配置/根变化使请求失效并丢弃旧范围的强制标记。`SourceChangeBatch.rebuild` 是一次性的完整重解析属性，失败重试不能丢失，后续普通保存不继承。工作线程在重建前替换 `SourceBuilder`，不给旧文件元数据，使全部接受文件实际重新解析；无论批次大小都创建新 `BuiltinIndex`，成功后统一替换，旧磁盘快照不提前删除。`builtinIndexCommands.ts` 提供确认、工作区/实际引擎校验和完成提示，不调用视图刷新；进度不等待快照落盘，任务错误通知不阻塞命令结束。实际引擎布尔上下文同时用于原生菜单与组合视图按钮，隐藏的 `index.refresh` 只作兼容分发；命令目录生成器区分隐藏兼容命令和按条件显示的命令。

内置索引的 `indexProgress.ts` 分别管理工作线程的文件计数和扩展宿主的批次计时。按文件处理结果累计解析、复用或跳过，每 200 ms 至多报告一次常规进度，阶段变化立即发送。宿主通过批次 ID 丢弃过期事件，使用单调时钟计入首次加载和文件发现，内存提交确认后停止，不等待压缩写盘。成功耗时按建立／重建、全量核对及增量更新分开保存在窗口内存中。建立或强制重建成功时另取系统时间，写入 `timings.build.completedAt`。悬停和工程诊断按扩展宿主的本地时区显示，文本和 JSON 报告保留 UTC 时间戳。

`BuiltinService.onDidChangeProgress` 独立于查询、提交和缓存持久化事件。状态栏在 `Indexing` 后显示百分比或阶段名，计时放在悬停提示和工程诊断中。可见的工程诊断限频刷新，维护命令不创建常驻进度通知。`src/diagnostics/builtinProgressPresentation.ts` 统一阶段、计时和文件统计文案。

`resourceLimits.ts` 统一查询与构建线程的堆上限：分别按模型预算八倍/四倍计算，最低 256 MiB、最高 2 GiB。重建保留两代数据，需要更高查询堆上限；这不是预分配。查询线程在准备模型及分段建表时检查可用堆余量，预留堆上限的 1/16，限定为 32–128 MiB；不足时中止事务，避免等到线程退出才报错。该检查不能覆盖所有原生分配或系统内存不足。`npm run benchmark:builtin:rebuild -- /path/to/source` 在内存中只读检查完整建立、强制重建及其间查询，不写工程或缓存，报告的是整个测试进程的 RSS 峰值。

`snapshotScheduler.ts` 独立调度后台写入，默认 750 ms 合并等待，同一时刻一个写入任务，只保留最新待写代次。开始写入时固定已提交磁盘条目引用，暂存模型不进入快照；编码约每 4 ms 让出事件循环，并在查询事务执行时等待。`snapshotCache.ts` 在原子替换前检查代次，过期任务清理自己的临时文件。后台保存不占查询消息链，正常停用尽力刷写、最多等待 2 秒。`BuiltinService.flush()` 与线程 `flush` 供停用及测试使用，不启动未使用过的索引；`cacheSaved` 只在最新磁盘代次提交后成立。

`sourceProvenance.ts` 在查询结果副本附加代次/文件哈希，不改共享模型。协议范围转换保留校验证据，符号搜索及关系图也传递它；`sourceLocationGuard.ts` 在用户选择文件时按文档版本缓存哈希校验。代码预览在校验通过后才替换目标，异步校验受共享位置代次保护；编辑器公共入口同样校验。旧调用节点的源文件指纹不匹配时明确报过期，不退到原行号碰运气。服务端缓冲区版本记录在磁盘同步确认后失效，覆盖层则直接保留最新脏模型；`builtinSaveOverlap.ts` 和 `builtinNonblocking.ts` 分别检查并发缓冲区与提交不刷新规则。

`sourceEncoding.ts` 归一化资源级编码策略，按 BOM、UTF-16 特征、受候选约束的 `chardet` 检测和配置编码解码。猜测最多采样 64 KiB，最低置信度 20/100；实际文本使用原生严格 Unicode 解码或经验证的 `iconv-lite` 解码。磁盘条目保存编码策略指纹和实际编码，策略变化不能走时间戳复用。编码分布及猜测/回退数量随文件贡献增减维护，不在每次查询重扫模型。跳过原因区分读取、编码、二进制、大小、解析及预算。

`gb18030Fallback` 在默认编码为 UTF-8 时用全文件严格验证和 GB18030 字节往返校验替代猜测。`builtinBatchActions.ts` 合并单选、多选及已入库文件的编码操作；`BuiltinService` 按工作区根和 URI 保存规则，单次增量更新选中文件。规则摘要进入磁盘快照兼容键，不改变运行中的工程范围键。工作线程按提交代次统计实际编码及来源，磁盘结果携带编码，内存覆盖层不沿用磁盘编码。`openSourceDocument` 只在首次打开目标时传入支持的编码；对既有文档复用缓冲区，保留位置指纹校验。

`cachePolicy.ts` 选择首个工程目录的 `.c-insight/index/builtin-<工作区标识>.json.gz`，并提供内部文件排除规则。快照格式 `c-insight-builtin-v7-tokens-…` 保留编码元数据、成员链、初始化表达式归属、指定字段的类型路径和着色所需的声明与使用信息。`memberChain` 沿 `subscript_expression.argument` 提取基座，下标表达式内部的标识符独立绑定。`snapshotReader.ts` 先验证格式与配置键，再流式解压并逐条还原文件。模型预算按序列化模型实际字节累计，快照压缩和解压大小分别限制在模型预算的四倍加 1 MiB。旧版 `v4-encoding`、`v5-subscript`、`v6-ownership` 模型不进入查询表，成功替换匹配当前配置的旧快照后向当前工程发送升级提示；只读写当前命名空间，不探测、迁移或删除旧名称和扩展私有缓存。`SnapshotCache.save(changed, snapshot, current?)` 使用原子写入和代次保护；未保存覆盖层不落盘。内置后端经 `AnalysisBackend` 接入，不调用外部提供程序，类型层次明确不可用，编辑器和代码预览共用 `semanticTokens.ts` 的符号类别与修饰符。`builtinColors.ts` 管理文档版本、取消、缓存切片和索引换代；预览在 TextMate 语法上叠加符号分类。底层 Tree-sitter 依赖和 WASM 技术名称不变，复制脚本仅打包三个运行资产。测试入口为 `builtinIndex`、`builtinEncoding`、`builtinScheduling`、`builtinCachePolicy`、`builtinSnapshotCache`、`builtinWorker` 及 `npm run test:e2e:builtin`。`npm run benchmark:builtin:update -- --baseline <提交哈希>` 使用临时合成文件对照单文件保存；`npm run benchmark:builtin -- /path/to/source` 只读测量首次/暖恢复，前台就绪与持久化等待分开报告。配置和使用见[内置索引指南](../user/builtin-index.zh-CN.md)。

引擎配置由纯模型 `analysisEngineModel.ts` 严格解析，只接受 `clangd`、`microsoft`、`builtin`。`analysisEngine.ts` 在激活及引擎设置变化时报告无效值；普通 `readConfiguration()` 不读取引擎，运行期诊断使用启动时已捕获的引擎，避免一次无效编辑破坏后台 UI。启动无效时不创建分析后端；运行期无效时保留当前引擎。会话解析拒绝旧 `tree-sitter` 标记，不将其丢弃后解释为默认 clangd。

### 4.3 clangd 生命周期层 `src/clangd`

| 文件 | 管理的功能 |
| --- | --- |
| `clangdManager.ts` | 定位、启动、重启和停止一个 clangd；持有客户端状态、配置变化、索引进度、编译数据库目录和意外退出后的有界恢复接线。 |
| `macroEncodingModel.ts` | 核对 GB 系编码磁盘文本、宏名称位置及字节偏移，验证宏 USR 偏移分量，并合并引用。 |
| `macroEncodingFallback.ts` | 共享引用入口的按需兼容查询；串行临时内存文档、独立观察者取消、超时、有界缓存、失效和集中可靠性状态。所有额外 RPC 仍经过 AnalysisService 的请求调度和计时，不嵌套占用调度槽。 |
| `macroEncodingNotice.ts` | 编码风险提示、会话去重、工作区持久忽略和最小范围开启配置。 |
| `privateMacroDocuments.ts` | 跟踪临时文档及有界关闭记录，防止临时诊断和位置泄漏到 UI。 |
| `clangdRecovery.ts` | 维护三分钟滑动窗口内最多四次的自动重启预算，并识别 `EPIPE`/流已销毁等进程退出后的次生传输错误。 |
| `navigationLanguageClient.ts` | `LanguageClient` 子类及 clangd 导航连接行为；同一轮断连只保留一条简洁传输诊断，连接重新运行后恢复正常记录。 |
| `languageClientFeatureFilter.ts` | 过滤会造成全局命令冲突的执行命令功能（Execute Command feature），同时保留文档同步和导航提供程序（Provider）。 |
| `clangdLocator.ts` | 配置路径、PATH 和常见安装位置中的 clangd 探测及版本检查。 |
| `clangdArguments.ts` | 组合受管理参数、编译数据库目录和用户自定义参数。启动进程不经过 shell。 |
| `compilationDatabase.ts` | 自动发现、路径排名、显式选择和发现缓存失效。 |
| `databaseRestartPolicy.ts` | 从工程诊断解析的条目计算命令摘要，保留重复项和参数顺序；计算数据库稳定、编辑空闲和重启间隔三个截止时间。 |
| `databaseRestartController.ts` | 合并文件事件，对照启动时的数据库，管理一次性提示、保存授权、等待状态、取消与失败恢复。 |
| `indexProgress.ts` | 解析 clangd `$/progress` 信息，维护后台索引的已完成数、总数和百分比状态。 |
| `clangdLog.ts` | 将 clangd 日志写入 VS Code LogOutputChannel。 |
| `clangdLogClassifier.ts` | 将 clangd 的 `I/E/V` 前缀和多行续行映射为正确日志级别，避免普通协议日志被误报为错误。 |

### 4.4 光标上下文 `src/context`

| 文件 | 管理的功能 |
| --- | --- |
| `contextController.ts` | 编辑器/光标防抖、跨慢速输入持续生效的编辑门控、generation、取消源、树双击后的随光标抑制、轻量与延迟详情查询、可靠性计算及结果分发。 |
| `cursorRefreshModel.ts` | 以文档版本和词法目标范围去重光标刷新，保存有界的已知无符号目标，并通过 `EditSelectionGuard` 关联一次编辑产生的多个选择事件及短暂位置偏差。 |
| `cursorSymbolEvidence.ts` | 纯函数判断基础查询是否提供符号证据，以及自动空位置应保留旧结果还是由显式意图发布空结果。 |
| `navigationDemand.ts` | 根据各导航窗口可见性和引擎能力，纯函数计算定义（Definition）、悬停信息（Hover）、引用（References）、调用者（Callers）、被调用者（Callees）等需求。 |

修改自动刷新行为时必须按改动范围补充 `navigationDemand.test.ts`、`cursorSymbolEvidence.test.ts` 或 `cursorRefreshModel.test.ts`，证明隐藏窗口不会意外请求、快速/慢速编辑及一次编辑的多个选择事件不会查询、短事件窗口外的方向键会恢复、同一词法目标会去重、无符号位置不会覆盖现有结果、显式意图不会被自动保护误拦截。Extension Host 验收还应在导航窗口可见时逐字符输入，并分别断言六类导航方法没有增加、随后主动移动能够恢复查询。

### 4.5 视图与代码预览（Code Preview） `src/views`

| 文件 | 管理的功能 |
| --- | --- |
| `viewLifecycle.ts` | 共享结果树及代码预览 Webview 注册、查询需求可见性事件、查找与统一释放，拥有本组视图注册资源。 |
| `viewCatalog.ts` | 只读纯模型，按清单顺序组合 16 个独立视图、本地化名称、英文别名、用途及已启用组合槽位。 |
| `viewDiscovery.ts` | 原生“打开视图”选择框、直接原生聚焦、首次可见提示；通过注入的注册包装器观察独立和组合原生栏目，不接入语义查询或布局调整。 |
| `resultTreeModel.ts` | 自绘树的纯状态模型：稳定节点标识、展开、懒加载投影、定位、全部折叠与异步结果代次。 |
| `resultTreeView.ts` | 现有树数据与 Webview 的宿主适配，校验导航、展开、可见节点描述和右键动作，保留层次展开事件与定位接口。 |
| `resultTreeWebview.ts` | 共享树的虚拟滚动、名称单/双击、独立箭头、键盘、ARIA、右键菜单、本地筛选与消息解析。 |
| `horizontalCallLayout.ts`、`horizontalCallClient.ts` | 调用者和被调用者的横向分叉树：按层布局、可视区域裁剪、连线绘制和拖动平移。 |
| `resultTreeFollowController.ts` / `resultTreeFollowModel.ts` | 文档符号和工程文件共用的焦点、锁定、菜单交互、成功打开清空、条件跟随、输入修订号与异步动作所有权；不拥有符号查询或文件扫描。 |
| `viewRegistry.ts` | 上下文（Context）、文档符号（Document Symbols）、调用者（Callers）/被调用者（Callees）的协调与展示；连接各独立 Explorer。它不是引用（References）固定（Pin）或 VS Code 资源的所有者。 |
| `treeNode.ts` | 通用树节点结构、状态节点和 `MutableTreeProvider`；为带源码位置的普通节点绑定统一激活命令和窗口作用域。 |
| `codePreviewProvider.ts` | 代码预览 Webview、CSP、源码加载、语义着色、可点击符号、单/双击导航、历史、增量滚动、相同目标元数据更新、锁定（Lock）、滚动/指针交互与上下文代次的写入仲裁、编辑范围感知与 200 ms 重绘合并，以及源码 `<code>` 元素的宿主预格式样式重置。 |
| `previewTextMate.ts`、`previewTextMateWorker.ts` | 内置索引的预览按需启动共享工作线程，使用随包提供的 C/C++ 语法和 Oniguruma WASM，缓存跨行状态并返回 UTF-16 着色区间。 |
| `sourceHighlight.ts` | 语义令牌（Semantic Tokens）解码、与语法区间合并、HTML 转义及精确目标范围叠加。 |
| `previewLexical.ts` | 逐行 C/C++ 词法回退；补全语法结果未覆盖的简单标签和属性标注，保留字符串与注释范围。 |
| `previewColors.ts` | 纯配色模型：跟随主题、固定深色、固定浅色和源码深色预设；按作用域、定义与调用修饰符匹配颜色，支持 39 个可覆盖类别、严格六位颜色校验和样式生成；不访问 VS Code、源码或分析引擎。 |
| `sourceLineCache.ts` | 引用和预览所需源码行的有界缓存。 |
| `previewRange.ts` | 向上/向下加载、范围裁剪和恢复的纯算法。 |
| `previewCandidates.ts` | 预览来源、候选定义／声明／工程同名符号的分组、位置去重、精确名称匹配和组内循环。 |
| `previewCandidatePicker.ts` | 从已打开文档识别原始标识符，构建原生快速选择列表，区分预览、在编辑器中打开与取消。 |
| `previewHeader.ts` | 单行预览头部的纯展示模型，统一初次渲染与元数据更新，处理重复标题、文件名、目标行号和完整路径提示。 |
| `previewHeaderClient.ts` | 单行头部的安全 DOM 更新、加载／失败状态与无障碍播报、窄栏工具按钮的局部聚焦滚动。 |
| `previewHistory.ts` | 代码预览前进/后退和有界记录。 |
| `previewClearGuard.ts` | 从预览打开编辑器期间阻止活动编辑器事件立即清空预览。 |
| `previewOwnership.ts` | 纯状态模型：把代码预览写权限绑定到上下文 generation；显式树/历史/关系图/预览内导航以及滚动/指针交互撤销旧代次，主动光标导航或显式刷新才重新取得写权限。 |
| `referenceExplorer.ts` | 引用结果、固定、已过期（stale）、可靠性、分页、搜索、分组、可配置的分组初始展开状态、证据过滤、选择和会话状态的唯一所有者。非平铺分组的子项已在内存中，切换展开设置不产生额外语义请求。 |
| `referenceModel.ts` | 定义（Definition）/声明（Declaration）/Call/Read/Write/Read-Write/Address/Macro 等分类及证据、置信度和语法推断。 |
| `callHierarchyViewState.ts` | 调用者/被调用者共享固定、固定符号和已过期状态；方向树及缓存仍保持独立。 |

文档符号的视口中心跟随由 `extension.ts` 监听活动编辑器可见范围并进行 75 ms 防抖，`documentSymbolFocusModel.ts` 以纯函数计算中心行和最深层包含符号，`ViewRegistry` 保存当前树的范围索引、恢复节点原始展示，再交由共享跟随控制器按焦点及锁定状态调度 `autoFollow`。该路径只能使用已加载的文档符号，不得从滚动事件调用 `AnalysisService`；窗口隐藏时必须停止调度。新增或修改规则时，应补充范围模型、共享控制器、浏览器及宿主焦点回归。

`CodePreviewProvider.configurationChanged` 将内容配置与配色配置分开：内容项调用 `refresh()`，配色项与主题变化仅发送 `previewColors`。浏览器只修改独立样式元素的 `textContent`；`previewReady` 同步页面创建期间的最新配色，隐藏窗口跳过消息。新增内容配置必须同步 `PREVIEW_CONTENT_SETTINGS`，由单测核对清单。`previewColors.test.ts` 覆盖纯模型、接线和消息分支；`test/e2e/suite/previewColorRegressions.ts` 在两种引擎的扩展宿主中以受控 Webview 验证渲染、查询和缓存次数。物理滚轮、颜色对比及验收记录见[配色验证](../validation/code-preview-fixed-colors.zh-CN.md)。

Webview 消息必须使用可判别动作类型，并在扩展宿主重新验证 URI、行号、字符和节点身份。所有源码内容进入 HTML 前必须转义。

文档符号单独启用 `filterLoadedChildren`，与工程文件共同使用 `persistentFilter`、`trackInteraction` 及隐藏时保留 Webview 上下文。`ResultTreeSource.loadedChildren` 只读取 `TreeNode.children`，生成包含折叠成员的 `filterSnapshot` 和稳定行索引，不调用懒加载回调；正常 `snapshot` 仍只投影展开节点。宿主只为文档符号发送 `filterRows`，浏览器按名称匹配并保留父链，筛选内的展开/折叠状态独立于普通树。输入文字留在浏览器，宿主只接收修订号；隐藏成员仍用登记节点校验导航和书签动作。中心标记变化走行描述补丁；自动定位按稳定 ID 判断目标是否仍在匹配投影中，而非比较行对象引用。关闭中心跟随时，成功打开清空可直接使用完整索引取得目标 ID，不为清空而展开祖先。调用者、引用及其他懒加载树不启用完整子项索引。

文档符号的独立运行期锁定由共享跟随控制器持有，`ViewRegistry` 通过 `cInsight.documentSymbolsLocked` 控制同一标题栏槽位的锁定/解锁图标；锁定撤销排队的自动动作，仍允许当前文件数据和中心标记更新。`documentSymbolSortModel.ts` 提供纯比较规则，协调层按同一父节点递归重排，节点 ID、父链及原始提供程序顺序元数据不变。`sortBy` 设置变化只重排内存，不进入引擎重启/重新查询路径；菜单按工作区优先写配置，并暂停菜单期间的跟随。工作区工具命令组只接收排序/锁定两个动作，不持有文档符号内部状态。锁定不写入会话快照。

### 4.5.1 组合视图（Combined View） `src/combined`

| 文件 | 职责 |
| --- | --- |
| `combinedModel.ts` | 16 个可组合功能、四个槽位、布局及悬停时长归一化、带比例的不可变插入排序、布局修订签名、菜单条件匹配、双向权重和单向后方余量分配。 |
| `combinedManifest.ts` | 提取运行时清单的字符串或 `{ value, original }` 本地化名称，提供安全回退，供组合工具栏及窗格名称使用。 |
| `combinedViewManager.ts` | 注册原生槽位，管理用户级布局、增删排序菜单、受限工具栏命令、显示实例可见性和释放。 |
| `embeddedView.ts` | 将已有视图显示层适配到组合内部的一个窗格，不拥有查询。 |
| `combinedWebview.ts` | 受控子文档消息桥、主题同步、局部状态、分隔条、悬停时序及动画、按排列方向自适应的组合总工具栏；只调整组合内部尺寸。 |
| `combinedReorderClient.ts` | 标题拖动的指针捕获、6 像素启动阈值、遮罩/浮层/插入线、轴向边缘滚动及统一取消；不移动 iframe DOM、不拥有业务状态。 |
| `embeddedTheme.ts` | 嵌套子文档的低优先级基础样式：公开主题变量驱动的滚动条、字体、链接、焦点和深浅控件外观，不覆盖功能配色。 |

查询和固定状态仍由原功能控制器拥有。树显示实例各有自己的模型；代码预览共享目标、锁定、所有权和令牌缓存，独立保存渲染范围及滚动。原生视图与组合显示位置的可见需求取或，重复显示不创建额外引擎。维护菜单或状态路由时应同时检查原栏目和两个组合中的相同功能，详见[组合视图验证](../validation/combined-views.zh-CN.md)。

拖动排序只提交源窗格、目标、插入侧和布局修订签名；宿主核对最新布局后保存一次用户设置，原位移动不写入。修改顺序时仅更新 CSS `order`，不重新插入已有 iframe。保存失败或请求过期时重新同步宿主布局并解除等待；修订签名覆盖启用状态、排列方向、扩展方向、顺序、基础比例及栏目展开占比，不包含标题或功能按钮的状态。拖动、分隔条和悬停互斥，结束后等待新的鼠标移动再扩展。控制器测试覆盖取消和清理，管理器受控测试覆盖保存失败，真实组合宿主检查顺序/比例持久化和零新增语义请求。

`CombinedLayout.hoverDirections` 按栏目身份保存可选的 `forward`／`backward`／`both`，参与布局修订签名。`combinedPaneHoverDirection()` 根据当前未折叠顺序计算缺省值：末尾双向，其余向右／下。`combinedLayout()` 在缺少新映射时把旧 `hoverDirection` 展开为现有栏目的显式选择，仅读取不写设置；下次用户修改布局时保存新格式。恢复默认删除单个键，新增栏目使用位置默认。方向入口只在子栏目菜单中，总方向按钮和统一方向菜单移除。

单向扩展从实际显示尺寸捕获快照，使用 `combinedOneWaySizes()` 按方向只分配目标后方或前方超过最小尺寸的余量，分别固定起始或末端边界，基础 `ratios` 不变；移出整个组合后统一恢复。配置元数据更新保留临时尺寸，方向、顺序、比例、折叠或容器尺寸变化重新建立基准。控制区进入时取消等待，以过渡守卫将像素快照写回 `flex-basis` 后冻结，避免跳到动画终点；新内容区移动再启动等待。子文档通过 `data-ci-hover-pause` 标记预览头部、树工具栏和搜索栏，消息桥报告保护状态；普通符号结果按钮不应被误认成整片工具栏。方向修改在操作区内延后尺寸重置，已有子文档不重挂载。维护时同时运行 `combinedHoverDirection.ts` 和 `combinedPaneDirections.ts`，检查混合方向动画坐标、排序／折叠默认、末尾／最小尺寸、控件位置、持久化和零查询，关联 CI-REG-053。

总工具栏由根布局类切换左侧竖排或顶部横排，按钮集中在 `#bar-actions`，不修改子窗格标题或重新挂载子文档。组合外层 `body` 显式设置 `padding: 0`，覆盖原生 Webview 的左右 `20px` 默认值；工具栏和子文档仍使用各自的内部边距。按钮聚焦后按 `#bar-actions` 的可见边界滚动自身，保证部分可见的按钮完整显示，不通过祖先滚动改变其他窗格位置。三个用户级时长设置经 `combinedHoverTiming()` 统一处理为 `0`–`10000` 毫秒，默认触发/动画/恢复为 `200/200/250`。管理器随布局发布时长，浏览器热更新等待计时及窗格容器上的 CSS 动画变量；减少动态效果仍优先。布局/元数据发布保留已触发的悬停目标，不能把尚在等待的候选当成已扩展；修改对应等待时长才重新计时。维护时运行 `test/e2e/suite/combinedToolbarTiming.ts`，检查左右贴边、几何位置、短/窄区域按钮可访问、多个组合热更新、零值、等待中的改值、减少动态效果和无额外查询。

子文档不会获得 VS Code 自动注入的 Webview 基础 CSS，因此 `embeddedDocument()` 在功能样式之前注入 `embeddedTheme.ts` 的低优先级样式层。消息桥同步公开 `--vscode-*` 变量、已知主题/辅助功能类和主题属性，清理已移除的主题变量但保留功能自己的类、变量及 DOM；旧 Chromium 通过根元素声明补充不可枚举的变量。代码预览的源码节点显式继承代码区字体，继续清除预格式化背景、圆角和内边距。主题更新不经过查询或重建页面路径，修改此契约时运行 `test/e2e/suite/combinedTheme.ts` 的原生/嵌套文档样式对比及 CI-REG-019、020、051。

可选的 `CombinedLayout.hoverSizePercentages` 按栏目身份保存当前组合的整数目标占比，规范化时只保留现有栏目和 `1–100` 的值，空映射省略。`combinedPaneSizes()` 的可选百分比参数限定目标后重新分配邻栏基础权重；单向仍通过 `combinedForwardSizes()` 从可见快照借后方余量，不把目标变成强制尺寸。子栏目菜单等待输入后重读最新布局，合并单个键；取消、移除、停用或释放后不写入。菜单／按钮区更新保留冻结几何，新的内容区移动才应用配置。基础分隔条不写入该字段，详见 `combinedHoverSize.ts` 的横纵几何、普通分隔条、状态与查询计数回归。

### 4.6 调用层次（Call Hierarchy） `src/callHierarchy`

| 文件 | 管理的功能 |
| --- | --- |
| `callHierarchyRepository.ts` | 调用层次根准备、传入/传出（Incoming/Outgoing）懒查询、源码修改后的按需缓存失效、方向独立 LRU、展开节点的定义/声明位置缓存、轻量源码读取、完整成员链实例分类、Microsoft 安全调用者（Callers）回退和被调用者（Callees）证据。树和关系图共用此仓库。 |
| `callOccurrenceModel.ts` | 将语义调用关系及其 `fromRanges` 投影为按源码位置排序的调用点，去除完全重复范围，并把每组最早调用点标记为唯一规范展开点。它是无 VS Code 依赖的纯模型。 |
| `memberCallerScopeModel.ts` | 从源码中保守识别 `base.member`、`base->member->nested` 和带单层括号的简单根变量，保留完整成员路径并提供位置/偏移换算；调用、数组、强制转换等复杂根表达式保持未解析。它是无 VS Code 依赖的纯模型。 |
| `macroCallerScopeModel.ts` | 保存宏调用者的原始查询位置、宏定义和可选展开函数目标；准确定位 `#define` 左侧名称，并提供稳定缓存键及定义引用排除规则。它是无 VS Code 依赖的纯模型。 |
| `microsoftCallerFallbackModel.ts` | 将引用（References）映射到最内层可调用文档符号（Document Symbol），形成保守的基于引用（References-based）调用者。 |
| `microsoftCalleeEvidenceModel.ts` | 汇总 Microsoft 原生传出调用（Outgoing Calls）的成功、空、失败、取消和耗时证据。 |
| `microsoftCallSyntax.ts`、`functionValueSites.ts` | 通过 `src/builtin/sourceParserClient.ts` 按需复用语法解析工作线程。局部变量按文档版本核对定义；传出补查只遍历目标函数，候选仍须由微软提供程序确认，不建立项目索引。 |
| `boundedProbes.ts` | 控制显式函数引用的补查数量、并发、截止时间和取消，超时后保留已确认的位置。 |

clangd 的 `CallHierarchyItem.data` 是后续请求所需的不透明数据，不能只保存显示字段后重建对象。Microsoft 传入调用（Incoming Calls）曾触发 cpptools 原生崩溃，因此安全回退（fallback）路径不能未经实测替换为原生调用。

调用者（Callers）/被调用者（Callees）树不会为一个语义函数建立额外的“函数 → 调用位置”层。`ViewRegistry` 将投影结果直接物化为调用点节点；只有规范调用点持有 `callPath` 和下一层加载器，其他同名调用点只负责代码预览（Code Preview）和编辑器导航。展开调用者规范节点时，`ViewRegistry` 在调用点前插入当前语义函数的独立声明；声明行没有 `callKey`，搜索可包含它，但批量展开、深度、预算、路径、会话与语义导出必须忽略它。根节点的显示定义位置和补充声明位置都不能写回 `CallHierarchyItem`，否则会破坏 clangd 的不透明 `data` 查询身份。

局部变量和形参通过 `localOwner` 保存所属函数。展开时，`IncomingCallResult.localDefinition` 单独投影成“所属函数 · 定义”，承担继续展开的入口；真实使用点来自 `calls`。定义行不占用使用点预算，不生成路径或图的边；导出时将已展开子树接到第一个实际使用点。微软被调用者的异步补查只合入当前可见、仍展开且源码版本未变的分支，不写入原生缓存。

`cInsight.callHierarchy.classifyMemberCallers` 默认关闭。不要求宏识别或局部变量归属的仓库调用在关闭分支中必须从 `prepare()` 直接调用 `AnalysisService.prepareCallHierarchy()` 并返回。光标导航启用宏识别时，普通同名非宏根保留快速返回；没有调用根或者提供程序改为另一个目标时，才检查定义源码是否为同名 `#define`。`ContextController` 通过 `PrepareCallHierarchyOptions.definitions` 共享已有定义请求；同时通过惰性 `hover` 回调共享至多一次悬停，在源码宏证据缺失时识别 clangd 明确报告的编译参数宏，不扫描数据库或实际使用候选。没有任何基础证据的标识符在空符号保护前也可复用这次悬停；所有导航隐藏或非标识符位置不因此启动新查询。两条关闭路径都不能进入成员访问链解析、根变量引用查询、成员候选源码读取或逐候选定义回退；成员分类与宏身份查询的工作量应分别计量。Microsoft 模式可以在 cpptools 不提供字段调用层次根时进入安全的定义加引用回退，但关闭配置时不得继续实例分类。

配置开启后，成员字段根可携带 `memberCallerScope`。纯模型把 `st->codecpar->sample_rate` 解析为根变量 `st` 和完整成员路径；仓库复用根变量的一次引用查询，以引用起点和路径共同校验候选。未打开的候选文件通过 `workspace.fs.readFile` 读取，已经打开的文件优先复用 `TextDocument.getText()` 以保留未保存内容；分类过程不得调用 `openTextDocument`，否则会向语言服务器发送 `didOpen` 并引发额外 AST、预编译头、诊断和语义着色工作。引用查询不可用时，定义回退最多处理 16 个候选，其余结果降级为无法确认。

开启配置时，同一变量和路径、其他变量或路径、无法归属的复杂表达式分别进入 `same-variable`、`other-variable` 和 `unresolved-variable`，三类全部保留。`ViewRegistry` 用不可导航的分隔节点按上述顺序展示；分隔节点不计入深度、节点预算、路径或导出。关系图边使用 `selected-variable-access`、`other-variable-access` 和 `unresolved-variable-access` 状态，并在会话快照中保存查询根及完整路径，以便恢复后继续展开时维持相同语义。此过程只能证明简单直接访问，不得扩展为别名或指针指向推断。关闭配置时不生成这些分组、边状态或会话作用域。

光标导航准备调用者根时会额外启用宏识别：定义位置的源码必须确认为同名 `#define`，才能保留宏身份；不得要求提供程序先返回函数调用根。数值宏、表达式宏、定义左侧名称及替换文本中的宏引用均可建立 `syntheticMacroRoot`，但右侧引用必须绑定它自己真正的定义，而不是当前行定义的新宏。已有不同的可调用目标时才保留原始不透明项并附加 `macroCallerScope`。默认传入展开必须从原始光标位置查询宏引用、排除定义，绝不能从展开后函数的声明位置查询引用。clangd 分支仅对已打开的引用文档查询所属函数，未打开或查询失败的文件保留准确可导航引用；每次传入查询对同一文件只解析一次，不得批量 `openTextDocument`，也不得把解析失败当作确认位于函数之外。取消仍抛出取消异常，不能缓存成部分成功。标题栏“查询宏展开后函数的调用者”优先复用原始目标；没有目标时，只有用户执行命令后才同步并按顺序尝试最多 16 个实际宏使用位置，并缓存首个可用根。失败不得清空现有宏结果。关系图和其他直接仓库调用不启用宏展示模式。回归包括真实 clangd 数值/表达式宏、宏别名替换项、未打开头文件引用，以及 `macroCallerRegressions.ts` 中对缺失 AST、取消、共享定义请求、缓存和默认/显式两种范围的行为测试。

源码证据缺失时使用 clangd 悬停证据回退，要求首行宏身份标题与同名 `#define` 展示同时匹配，不能把普通文档中的宏示例当作证据。无源码定义时 `definitions=[]`，`queryRange` 精确记录所选拼写，`macroCallerAnchor` 统一为树根提供使用锚点，预览模式为引用而非伪造定义；调用者仍列出这个使用点。保留的函数目标只能通过显式展开命令进入函数范围。悬停失败保留原生结果，取消传播；普通同名函数不新增悬停请求。该回退仅用于 clangd 的宏身份识别；定义与工作区符号查询仍直接使用提供程序结果。

### 4.7 类型层次（Type Hierarchy） `src/typeHierarchy`

| 文件 | 管理的功能 |
| --- | --- |
| `typeHierarchyRepository.ts` | prepare/supertypes/subtypes 请求、源码修改后的按需缓存失效、方向独立缓存和不透明条目（opaque item）保存，供树与关系图共用。 |
| `typeHierarchyExplorer.ts` | 父类型（Supertypes）/子类型（Subtypes）树、懒加载、搜索、过滤、展开深度、限制状态和导出。 |

### 4.8 包含层次（Include Hierarchy） `src/includeHierarchy`

| 文件 | 管理的功能 |
| --- | --- |
| `includeModel.ts` | 解析 `#include`、生成用于编辑去重的 Include 指令指纹、解析 shell 风格编译命令和 `-iquote/-I/-isystem` 搜索路径。 |
| `includeResolver.ts` | 根据引用方式和搜索路径解析用户头、系统头及未解析原因。 |
| `reverseIncludeIndex.ts` | 被包含关系（Included By）的按需工作区反向索引、进度、取消、generation 和文件增量更新。 |
| `includeHierarchyRepository.ts` | 正向（forward）缓存、共享解析器（resolver）和唯一反向索引（reverse index）；树和关系图共用。 |
| `includeHierarchyExplorer.ts` | 包含文件（Includes）/被包含关系两棵独立树、懒加载、搜索、深度展开、限制状态、导出，以及打开文档修改的 500 ms 合并和 Include 指纹门控。 |

普通包含文件或包含关系图（Include Graph）不应隐式建立反向索引；只有明确的被包含关系操作可以调用 `incoming`。扫描结果必须完整且 generation 仍有效后才能原子发布。

### 4.9 关系图（Relationship Graph） `src/relationshipGraph`

| 文件 | 管理的功能 |
| --- | --- |
| `graphModel.ts` | 稳定节点/边 ID、有界图模型、语义方向和 Text/JSON/Mermaid 导出。 |
| `relationshipGraphPanel.ts` | 编辑区 WebviewPanel、SVG 交互、调用/类型/包含/定义（Call/Type/Include/Definition）图准备与展开、搜索、过滤、导航、书签、会话和资源释放。 |
| `graphSessionLifecycle.ts` | 区分用户关闭面板与扩展关闭，决定图会话是否保留。 |

语义边方向固定为调用者（Caller）→被调用者（Callee）、Supertype→Subtype、Includer→Included、Owner→Defined Entity。屏幕上的父子方向不得反向污染导出语义。

### 4.10 工作区工具（Workspace Tools）

| 文件 | 管理的功能 |
| --- | --- |
| `history/navigationHistoryModel.ts` | 管理共享历史、返回位置及前进分支。箭头只遍历已显示的预览，跳过仅编辑器操作、旧版记录和不可用位置。 |
| `history/navigationHistoryExplorer.ts` | 管理导航历史列表、来源筛选、按访问保存的滚动位置和按钮状态。列表可见时才生成树节点；代码预览（Code Preview）确认显示后提交记录或移动游标。 |
| `bookmarks/bookmarkModel.ts` | 书签分组、排序、过滤、重命名、去重、导入导出和符号重定位算法。 |
| `bookmarks/bookmarkExplorer.ts` | workspaceState 持久化、书签树数据、文件访问和命令交互，渲染交给统一结果树。 |
| `symbols/symbolSearchModel.ts` | 工作区符号（Workspace Symbols）的过滤、类型/文件/目录分组和结果上限。 |
| `symbols/symbolSearchExplorer.ts` | 符号搜索（Symbol Search）的 Webview View 提供程序、防抖查询、generation、分组/过滤、统一导航和会话状态；文件读取与命令执行仍由扩展宿主持有。 |
| `symbols/symbolSearchWebview.ts` | 顶部常驻搜索框、独立滚动结果区、严格 CSP、HTML 属性转义及入站消息白名单；动态符号文字仅通过 DOM `textContent` 写入。 |
| `symbols/symbolPresentation.ts` | 文档/工作区符号（Document/Workspace Symbols）的“大纲”（Outline）风格 ThemeIcon 映射。 |
| `symbols/documentSymbolFocusModel.ts` | 文档符号视口中心行计算，以及按层级、范围宽度和提供程序顺序选择包含符号的纯算法。 |
| `symbols/documentSymbolSortModel.ts` | 文档符号排序值归一化与同层位置、自然名称、类型比较；不依赖 VS Code，不改变节点身份或子树。 |

### 4.10.1 工程文件 `src/projectFiles`

`projectFileOpenOptions.ts` 为工程文件显式打开读取目标 URI 的资源级 `persistentOpen` 设置，默认普通标签页。共享导航命令只为 `projectFile` 节点传递该选项，保留原子选区与程序化导航保护；资源文件的 `vscode.open` 使用相同策略，其他结果视图不变。

`src/projectFiles/` 独立管理工程文件：`projectFileModel.ts` 管理稳定自然排序、文件数量上限、Git 元数据排除与常见二进制判断；`projectFilesExplorer.ts` 管理无语义引擎依赖的工作区文件枚举、可见性、串行可取消扫描、500 ms 文件事件合并、活动编辑器标记、排序及文本/资源文件激活。该视图复用共享结果树的可选常驻搜索模式；筛选只在 Webview 的已加载清单上执行，活动标记通过行元数据补丁更新，不为切换编辑器重传整份清单。URI 由宿主中已有节点解析，不接受 Webview 自报路径；资源文件右键打开沿用与双击相同的宿主入口。

`projectFileFollowModel.ts` 保留共享纯策略的兼容导出；实际焦点、应用可见性、打开过程、菜单交互、跟随配置与独立锁定由 `ResultTreeFollowController` 统一管理，并与文档符号复用。高亮仍由各功能模块更新，不受锁定影响；焦点离开后的动作经过 100 ms 合并，执行前复核目标与操作代次。共享 Webview 不传输筛选文字；自动清空不复用会聚焦输入框的手动清空入口。成功打开（含同一目标）和普通跟随分开处理；浏览器拒绝迟到操作清空新查询。锁定命令只更新运行期状态及独立上下文键，不能借用持久化跟随配置或影响其他窗口。

工程文件的 `autoFollow` 浏览器消息按筛选后的行序号和列表实际高度计算居中滚动，并限制在合法范围内，不增加首尾空白。同一目标仍可见时，重复消息不覆盖手动滚动；完整视图重新获得焦点或自动跟随重新启用时重置去重状态，明确打开与筛选清空也允许重新定位。其他结果树的通用 `reveal` 消息不因此改变。

文档符号和工程文件的每个显示实例记录最后接受的跟随目标和列表高度。`ResizeObserver` 发现收缩后的目标越界时，等待尺寸稳定 100 ms 后发送带稳定 ID 和输入修订号的 `viewportClipped`，不要求目标在收缩前仍可见，以覆盖展开后已经滚远的情况。滚轮取消待执行修正和当前动画，但保留目标身份；单独滚动不调度居中，后续缩回仍能恢复。宿主验证缓存节点、当前实例和输入归属，再交给共享跟随控制器复核目标、锁定、焦点与跟随设置。已有普通定位优先；尺寸修正使用内部 `clear: "never"`，只读当前行缓存，不清空筛选、不展开祖先、不查询引擎或扫描文件，仍可见时不滚动。搜索投影按稳定 ID 定位，不比较行对象身份。尺寸修正使用原生 `scrollTo({behavior:"smooth"})`；系统媒体查询或 VS Code 的减少动态效果类启用时直接定位。焦点、新输入、锁定或显式定位停止动画并取消旧锚点，临时零高度延后到恢复可用尺寸再处理。相关回归为 `resultTreeClient`、`resultTreeFollowController` 和真实组合宿主的 `combinedViewportFollow.ts`，关联 CI-REG-056。

### 4.10.2 搜索与替换 `src/textSearch`

| 文件 | 管理的功能 |
| --- | --- |
| `searchModel.ts` | 查询与匹配类型、内容哈希、替换文本应用和保留大小写；历史 JavaScript 匹配辅助函数仅用于独立测试夹具，不再决定查询结果。 |
| `nativeSearchQuery.ts`、`nativeSearchProcess.ts` | 构造原生匹配与文件规则，读取 ripgrep JSON 流，将 UTF-8 偏移转换为 UTF-16 位置；磁盘与内存共用后端，取消时终止进程。 |
| `nativeReplacement.ts`、`ripgrepSearch.ts` | 前者把编辑器替换占位符转换为原生捕获组展开；后者只定位随包原生程序。不使用私有 VS Code 路径或 JavaScript 匹配回退。 |
| `searchResultWindows.ts` | 查询结果共享会话及只读编辑器大窗口；保留完成／取消快照，隔离新查询、替换权限和导航选择，跟踪源码过期及窗口可见性。 |
| `searchWorker.ts`、`matchingPool.ts` | 保留的独立匹配器测试夹具及取消异常类型；当前搜索查询不使用 JavaScript 匹配线程。 |
| `searchDiagnostics.ts` | 按需收集分段时间、首批结果、读取量及后端／进程计数，不记录查询、路径或源码；并发阶段时间不可相加当作墙钟时间。 |
| `fileRules.ts` | 嵌套 `.gitignore`、包含／排除 glob、VS Code 条件排除、BOM 与 `files.encoding` 解码、二进制和不确定解码拒绝。 |
| `workspaceSearch.ts` | 多根及文件范围、原生忽略规则、`search.maxResults`、内存文档优先、最多 8 个并发命中校验及摘要；不依赖分析引擎。 |
| `textSearchExplorer.ts` | 显式启动查询、共享状态与修订号、所有呈现隐藏后的取消、已知 ID 导航、勾选、差异计划、确认替换和受影响文件更新。输入和编辑不启动扫描。 |
| `replacementPlan.ts` | 有界只读差异快照、全部目标哈希／版本核对、信任／只读检查及 WorkspaceEdit；不直接写文件或保存。 |
| `searchPresentationDelta.ts` | 每个呈现只传新增／变化文件和复选框差量；隐藏／重建释放旧游标，首次就绪及重新显示完整同步，不把源码 URI 或哈希送到浏览器。 |
| `textSearchWebview.ts`、`textSearchClient.ts`、`textSearchPresentation.ts`、`textSearchLabels.ts` | 常驻控件、文件分组投影和可见行虚拟渲染；按稳定 ID 复用行及实际点击令牌，选中／进度更新不重建结果树。各呈现保留独立滚动／折叠，查询、结果及勾选由宿主持有。 |

专项宿主入口为 `test/e2e/runTextSearchTest.ts`；自动覆盖和 Remote／鼠标人工重点见[搜索与替换验证](../validation/text-search.zh-CN.md)。

### 4.11 会话 `src/session`

| 文件 | 管理的功能 |
| --- | --- |
| `workspaceSessionModel.ts` | 版本化快照类型、解析校验、字节预算降级、跨引擎语义状态隔离。 |
| `workspaceSession.ts` | workspaceState 读写、串行保存、定时自动保存和关闭时最终保存。 |

快照只保存可稳定重建的数据，不保存 clangd opaque item。新增 section 时必须定义：格式版本、尺寸上限、无效数据处理、跨引擎策略、URI 可用性检查和恢复取消点。

### 4.12 诊断 `src/diagnostics`

| 文件 | 管理的功能 |
| --- | --- |
| `analysisReliability.ts` | 根据引擎、索引、编译数据库和文件编译命令形成可靠性等级与问题。 |
| `reliabilityStatusPresentation.ts` | `statusProblems()` 从完整可靠性信息中筛出需要处理的问题，供状态栏计数、颜色和操作菜单共用。启动、重启和索引活动单独显示。 |
| `reliabilityStatusBar.ts` | 管理状态栏和悬停信息。`indexing` 标记让可见进度使用黄色背景，`severity` 决定点击和悬停提示：警告或错误指向 `cInsight.setup`，正常或仅索引时指向工程诊断。错误背景优先。 |
| `projectDiagnosticsModel.ts` | 编译命令拆解、缺头文件识别、结构化报告、脱敏和文本输出。 |
| `projectDiagnostics.ts` | 工程诊断（Project Diagnostics）树、VS Code diagnostics 收集、引擎状态、提供程序（Provider）证据及报告导出。 |
| `colorDiagnostics.ts` | 管理“语义着色与配色”子树及配置入口。读取预览实际渲染结果和编辑器配色同步摘要，局部刷新，不重新扫描工程或请求语义令牌。备份规则和目标路径仅在本地查看。 |
| `databaseLog.ts`、`databaseLogWorker.ts`、`databaseDiff.ts` | 串联编译数据库事件和通知。调试时复用正常读取的字节；独立线程按活动路径保留最近有效快照，对比原始摘要和未按文件去重的条目。过期任务合并，关闭调试释放快照。 |
| `logger.ts` | 统一扩展日志等级、延迟求值、调试操作编号和会话路径脱敏。 |
| `runtimeDiagnostics.ts` | 进程内计数器和 gauges，包括调度、缓存、查询和图渲染指标；不上传遥测。 |

扩展日志通过 `InsightLogger` 写入 C Insight 通道。一般事件用 `info`，降级和慢请求用 `warn`，失败用 `error`，取消和决策细节用 `debug`。用 `trace()` 返回的可选函数关联一次操作，用 `compact()` 汇总高频事件。耗时参数用回调延迟计算；路径先经过 `file()`，异常单独传参，只记录类型和错误码。禁止记录请求正文、命令、宏值及缓存键。语言客户端仍使用独立的 clangd 日志通道。

内置索引的状态栏按实时批次判断运行状态，工程诊断和结果视图共用 `builtinReliability()` 的完整可靠性判断。`syntax-index` 仅作提示，`source-index-partial` 在存在未忽略的非二进制跳过项时计为一个警告。维护命令使用普通完成通知，引用和调用树继续按实际覆盖范围判断空结果文案。

调度器接收可选的 `Trace` 回调，在入队、合并、开始和结束时记录同一编号。Microsoft 请求只提取方法名；搜索与替换记录汇总计时和数量。视图用 `observe()` 跟踪已有 Promise 的结果，不再发起请求。

`debug` 模式按批次记录内置索引的触发、快照选择、文件枚举和提交；工作线程只在收到调试标志时发送编码样例，路径在扩展宿主转换。日志等级不参与缓存兼容性计算。

`indexWorker.ts` 在批次提交时替换跳过记录并汇总磁盘模型字节数。`skipRevision` 使诊断分页独立于符号索引代次；`skipPage` 按原因、文件名和 URI 每页返回至多 100 项。`builtinFileDiagnostics.ts` 构造诊断树并处理单文件菜单，`builtinLimitActions.ts` 负责资源上限调整和单文件例外确认，`builtinSkipLabels.ts` 统一原因、建议和大小文案。导出报告包含汇总，不附加跳过文件清单。

`builtinBatchActions.ts` 先选择操作，再按需读取适用的分页。列表加载中若代次改变，则放弃本次读取；选择完成后通过 `fileCoverage` 按 URI 复核已提交的磁盘状态，过滤失效项。恢复警告和撤销例外直接核对持久化规则，因此也能清理已经修复或移走的文件。

`builtinService.ts` 按有序根目录隔离 `workspaceState` 规则。每次批量增删规则只写一次；忽略只更新统计，大小例外参与缓存兼容性验证并触发一次索引更新。重试经 `SourceChangeJournal` 合并；含重试的批次达到 100 个变更时，通过一次工作区文件枚举核对路径和排除规则，仅提交变更集。待处理变更超过 10,000 个时沿用完整核对策略。

可靠性、微软提供程序状态和编译数据库通知模型由调用方传入 `vscode.l10n`。按问题代码决定颜色与菜单，按通知项的 `action` 分派操作。缓存工作线程保留原始原因，界面由 `cacheWarningMessage()` 翻译已知原因。新增文案后运行 `npm run l10n:export`，补齐简体中文资源，再用 [analysisLocalization](../../test/unit/analysisLocalization.test.ts) 检查实际生成的状态、原因及按钮。

### 4.13 命令层 `src/commands`

| 文件 | 管理的功能 |
| --- | --- |
| `registerCommands.ts` | 命令组合根，只注入各组需要的依赖。 |
| `commandRegistrar.ts` | 类型化命令注册函数签名。 |
| `viewCommands.ts` | 注册统一打开视图入口，委托 `ViewDiscovery`。 |
| `navigationCommands.ts` | 定义（Definition）/声明（Declaration）、统一树位置单击/双击、预览和打开位置等导航命令。 |
| `referenceCommands.ts` | 引用（References）查询、刷新、固定（Pin）、过滤、分组、分页和导出。 |
| `callHierarchyCommands.ts` | Incoming/Outgoing、刷新、固定、展开、路径搜索和导出。 |
| `hierarchyCommands.ts` | 类型/包含层次（Type/Include Hierarchy）的显示、刷新、展开、搜索、过滤和导出。 |
| `workspaceToolCommands.ts` | History、书签（Bookmarks）、符号搜索（Symbol Search）和工作区会话（Workspace Session）命令。 |
| `diagnosticCommands.ts` | 工程诊断（Project Diagnostics）、编译数据库选择、复制/导出报告和索引操作。 |
| `projectSetup.ts` | 读取当前引擎、启动失败原因、内置索引和工程诊断快照，生成按问题分组、操作去重的菜单并附加通用入口。 |
| `analysisPaths.ts` | 处理 clangd 和编译数据库路径输入、文件浏览、校验和工作区写入。路径变更由配置监听器处理，原路径重试显式刷新。 |
| `extensionControlCommands.ts` | 原生入门指南、用户手册、关于、引擎控制和扩展级刷新。六步引导由 `package.json` 的 `walkthroughs`、两份 `package.nls` 语言资源及 `media/onboarding/` 插图组成。 |

新增命令的顺序是：修改 `package.json` contribution → 更新 NLS → 运行 `npm run ids:generate` → 在唯一一个命令组注册 → 更新中英文用户手册。自动测试会要求每个 manifest 命令恰好有一个注册位置。

首次栏目提示使用私有 `globalState.viewDiscoveryNoticeShown`，当前宿主／配置文件独立保存，不同步或按版本重置。注册包装器覆盖 `ViewLifecycle`、符号搜索、工程文件和组合槽位；保留原提供程序的解析参数、取消令牌、返回值及释放职责。`ready()` 在命令注册完成后调用，解决恢复出的可见栏目先于命令出现的时序。实际原生可见性与自动查询的有效可见性分别维护，导航历史和书签不需要为了提示而接入查询事件。编辑器右键入口使用独立的 `0_navigation_cInsight` 分组，排序在 clangd 的 `0_navigation` 后，由 VS Code 在组边界显示分隔线；组内 `1–7` 保留内部顺序及符号导航子菜单，不修改其他扩展贡献。命令参考生成器解析本地化父菜单路径。

### 4.14 通用工具 `src/utils`

| 文件 | 管理的功能 |
| --- | --- |
| `callHierarchy.ts` | 调用节点稳定键、递归判断和显式函数/成员函数指针调用语法证据。 |
| `documentEvents.ts` | 通过 URI 的 `output` 方案识别 VS Code 输出文档。处理源码编辑、选区、视口或缓存失效前排除它，避免日志写入触发新日志或取消查询。 |
| `callPath.ts` | 有深度、路径数和访问节点上限的调用路径搜索。 |
| `typeHierarchy.ts` | 类型稳定键、递归、关系证据、过滤和 Mermaid 方向。 |
| `definitionLocation.ts` | 比较定义（Definition）、声明（Declaration）与提供程序位置，选择实现优先的展示位置并保留声明回退证据。 |
| `hierarchyTreeState.ts` | 每个方向独立的节点数、重复集合和剩余预算。 |
| `hierarchyExpansion.ts` | 展开停止原因及统一提示。 |
| `hierarchyExport.ts` | 调用/类型/包含（Call/Type/Include）通用的版本化 Text/JSON/Mermaid 导出模型。 |
| `lruPromiseCache.ts` | 可合并进行中 Promise、失败不留存的有界 LRU。 |
| `exportBudget.ts` | 按 UTF-8 字节限制编码导出，防止超大副本长期驻留。 |
| `exportWriter.ts` | VS Code 文件选择和受预算保护的导出写入。 |
| `sourceLocationGuard.ts` | 复用已加载的文档，按 VS Code 版本选择是否传入索引编码。预览和跳转前校验源码，防止用过期结果定位。 |
| `viewActionError.ts` | 处理视图操作失败，记录导航错误并显示提示。用户取消操作或已提示编码不一致时，不再弹出错误。 |
| `editorNavigation.ts` | 源码定位的共享编辑器打开入口；在 `showTextDocument` 中一次传入目标光标位置，再仅调整可见范围，避免文件恢复位置进入原生后退/前进历史；保留各入口的标签页与居中策略。 |
| `mermaid.ts` | Mermaid 标签转义和调用边渲染。 |
| `viewPin.ts` | 固定（Pin）状态下自动/手动更新的统一纯策略。 |
| `cursorFollowSuppression.ts` | 记录树双击的编辑器目标，过滤程序化编辑器/选区事件，并在鼠标或键盘移动到其他位置时恢复随光标刷新。 |
| `treeLocationInteraction.ts` | 将同一窗口、同一稳定节点在配置时间内的两次激活分类为单击预览或双击打开；不持有 VS Code 资源。 |
| `viewStatusModel.ts` | 空闲（Idle）、加载中（Loading）、空结果（Empty）、已取消（Cancelled）、已过期（Stale）、结果受限（Limited）、失败（Failed）的纯展示模型。 |

## 5. 本地化

运行时字符串使用 `vscode.l10n.t()`，源文作为英文 key，由以下文件提供目录：

- `l10n/bundle.l10n.json`：英文运行时目录。
- `l10n/bundle.l10n.zh-cn.json`：简体中文运行时目录。
- `package.nls*.json`：仅用于 manifest 的命令、视图和配置文本。

修改运行时文本后运行 `npm run l10n:export`，翻译新增中文条目，再运行 `npm run l10n:check`。不要只改一个语言目录。

中文界面文案遵循以下约定：

- “显示”用于在现有视图中呈现语义结果；“打开”用于进入编辑器、面板、文件或设置。
- “清除”用于删除搜索条件、历史或已保存状态；“重置”用于恢复布局或参数默认值。
- 尚未产生的用户数据使用“暂无”；查询完成但没有命中使用“未找到”。
- 引擎或功能无法提供能力使用“不可用”；请求发生异常使用“查询失败”。
- 中文与 `clangd`、`JSON`、`Mermaid` 等拉丁文字术语之间保留一个半角空格，命令 ID、配置键和协议字段保持原样。

## 6. 脚本与自动生成内容

| 文件/命令 | 用途 |
| --- | --- |
| `scripts/check-localization.mjs` / `npm run l10n:check` | 检查运行时目录、manifest NLS 和引用键同步。 |
| `scripts/generate-id-registry.mjs` / `npm run ids:generate` | 从 manifest 生成 `src/ids.ts`；`ids:check` 只检查漂移。 |
| `scripts/generate-command-reference.mjs` / `npm run docs:commands` | 从 manifest 同步生成中英文用户手册命令参考段落；`docs:commands:check` 检查漂移。 |
| `scripts/localize-chinese-guide-terms.mjs` / `npm run docs:terms` | 按小节统一中文用户手册中的界面术语；首次出现保留英文括注，并跳过代码段；`docs:terms:check` 在质量门中检查漂移。 |
| `scripts/format-markdown-prose.mjs` / `npm run docs:prose` | 合并根目录维护文档和 `docs/` 中普通段落、列表项的不合时宜硬换行，同时保留标题、表格、代码块和其他 Markdown 结构；`docs:prose:check` 防止格式回退。 |
| `scripts/check-document-links.mjs` / `npm run docs:links:check` | 检查仓库内 Markdown 本地链接的目标是否存在；标准质量门会自动执行。 |
| `scripts/generate-third-party-notices.mjs` / `npm run third-party:generate` | 从锁定的生产依赖及其许可证文件生成 `THIRD_PARTY_NOTICES.md`；`third-party:check` 检查漂移。 |
| `scripts/bundle-extension.mjs` | esbuild 生产打包入口，保持 `vscode` 外部依赖并启用客户端匹配器兼容补丁。 |
| `scripts/copy-search-assets.mjs` | 将锁定依赖的跨平台 ripgrep 二进制及许可证复制到 `dist/ripgrep`；与匹配线程一起纳入 VSIX，运行时按宿主平台／架构选择。 |
| `scripts/release-targets.mjs` | 统一维护正式发布平台、Universal 资源清单、ARM 目录映射和临时包命名。 |
| `scripts/package-release.mjs` / `npm run package:release` | 完整检查后，在隔离目录生成 7 个平台专用 VSIX、1 个 Universal 和统一校验和，不裁剪工作副本的 `dist`。 |
| `scripts/verify-release-assets.mjs` / `npm run package:release:verify` | 独立核验全部附件的 CRC、平台标记、版本、资源、执行权限、共享内容一致性及 SHA-256。 |
| `scripts/verify-marketplace-auth.mjs` / `npm run marketplace:auth:check` | 仅在授权的 GitHub 手动工作流中交换 OIDC 短期凭据并只读验证发布者访问；不上传扩展、不保存 PAT。 |
| `scripts/publish-marketplace-release.mjs` | Release 成功后从可信主干校验事件、Tag 提交及 GitHub 的正式附件，核验全部字节和目标后用 OIDC 短期凭据自动上传 8 个包；与手动只读认证分离。 |
| `scripts/languageclient-minimatch-compat.mjs` | 仅在打包时适配 `vscode-languageclient@10.1.0` 两处旧匹配器检查；版本、源码位置或打包覆盖不符时终止构建。 |
| `scripts/benchmark-large-workspace.mjs` / `npm run benchmark` | 运行大规模纯模型基准和预算门槛。 |
| `scripts/acceptance-ffmpeg.mjs` / `npm run acceptance:ffmpeg` | 只读启动真实 clangd，验证 FFmpeg 编译数据库及代表性 LSP 查询。 |

## 7. 测试结构

工程文件测试包括 `projectFileModel.test.ts`、`projectFileFollowModel.test.ts`、共享结果树浏览器用例及 `test/e2e/runProjectFilesTest.ts`、`suite/projectFiles.ts`、`suite/projectFilesFollowing.ts`。`npm run test:e2e:project-files` 创建独立临时多根工作区，验证排除、排序、活动文本/资源文件、文件事件、隐藏暂停、预览/打开、焦点与锁定及显式数量上限；临时工作区在宿主退出后删除。居中滚动计算由浏览器脚本测试覆盖，原生显示效果按[工程文件验证](../validation/project-files.zh-CN.md)中的人工清单检查。

测试选择矩阵、分层命令及人工冒烟清单见[测试指南](../validation/regression-testing-guide.zh-CN.md)，问题记录见[回归案例库](../validation/historical-issues.zh-CN.md)。收到实际反馈时，复用或新增稳定编号，记录环境、复现、证据与未确认项；修复时补自动断言和人工检查，交付时给出编号、本次执行结果及验收状态。

### 7.1 单元测试

`test/unit/*.test.ts` 与纯 Model/Utils 一一对应。新增规则至少覆盖：正常结果、空结果、取消/限制、重复/递归、异常输入和兼容旧格式。重要架构守卫包括：

- `commandWiringCompleteness.test.ts`：命令 contribution 与唯一注册点一致。
- `viewTitleIcons.test.ts`：所有 `view/title` 主要导航操作都声明 VS Code 主题图标，避免退化为占据一整行的文字按钮。
- `documentationCompleteness.test.ts`：配置、命令和视图全部出现在用户手册。
- `localizationManifest.test.ts`：中英文 manifest 文本完整。
- `secondPhaseCompatibility.test.ts`：旧会话和导出格式保持兼容。
- `editorNavigationWiring.test.ts`：源码打开入口共享原子定位，不在打开后再次赋值光标，不通过清空历史隐藏冗余记录。

### 7.2 集成与 E2E

- `test/integration/clangdHandshake.test.ts`：真实 clangd 初始化及调用层次（Call Hierarchy）协议。
- `test/fixtures/basic-cpp/`：隔离的最小 CMake/C++ 工程和编译 flags。
- `test/fixtures/definition-candidates/`：可直接打开的内置索引测试工程，包含两个条件编译分支和文件私有同名函数。见[候选切换验收步骤](../validation/code-preview-header.zh-CN.md#候选切换示例)。
- `test/e2e/runTest.ts` + `suite/index.ts`：C Insight/clangd Extension Host 主回归。
- `test/e2e/runCommandLineMacroTest.ts` + `suite/commandLineMacros.ts`：独立编译参数宏场景，核对精确引用、宏调用者全部位置、根锚点、显式展开函数与源码宏对照；`suite/commandLineMacroAutoRefresh.ts` 检查六种受控可见性和一次悬停共享，非真实布局/原生鼠标覆盖。`suite/commandLineMacroFunctionCalls.ts` 比较宏值 `1`、`0` 时的生效分支和函数式 `-D` 宏展开调用，对比提供程序与树投影的名称及准确位置，保持查询宏与查询函数的范围分离。配合 `scripts/probe-command-line-macros.mjs` 排除 VS Code/插件转换因素。`test/fixtures/command-line-macros/build.mjs` 生成真实编译数据库并编译运行，`test/integration/commandLineMacros.test.ts` 在独立临时目录做两种宏值的编译正负对照；主干 CI 依次运行默认与禁用分支专项。详见[编译参数宏验证](../validation/command-line-macros.zh-CN.md)。
- `suite/editorNavigationRegressions.ts`：clangd 与 Microsoft 两套 Extension Host 均执行的真实 VS Code 原生后退/前进回归，覆盖关闭文件的旧光标恢复、已打开文件、同文件跳转、树激活、代码预览消息和关系图；临时纯文本夹具位于系统临时目录，不修改用户工程。
- `runMicrosoftProbe.ts` + `suite/microsoftProviderProbe.ts`：只加载 cpptools，探测公开提供程序（Provider）能力。
- `runMicrosoftEngineTest.ts` + `suite/microsoftEngine.ts`：最小工程 Microsoft 模式回归。
- `runFfmpegMicrosoftTest.ts` + `suite/ffmpegMicrosoft.ts`：真实 FFmpeg Microsoft 模式回归。
- `testLaunchArgs.ts`：为每个 Extension Host 分配独立临时用户数据和扩展目录，避免修改用户配置或争抢实例锁。

E2E 默认需要图形环境；无桌面环境使用 `xvfb-run`。Microsoft 测试还需要安装对应 cpptools 扩展，可通过环境变量覆盖扩展和 VS Code 路径。

## 8. 常用开发流程

```bash
npm ci
npm run compile
npm run lint
npm test
npm run check
npm audit --audit-level=low
```

`npm run check` 依次执行 lint、测试、本地化检查、ID 漂移检查、中英文命令参考、中文术语、正文换行、文档链接、当前版本发布说明契约、第三方声明漂移检查和生产构建，是每次提交前的最低门槛。`npm run release:notes:check` 单独验证 `docs/releases/v<version>.md` 的版本、中英文章节、版本比较链接和未完成占位符。`npm audit --audit-level=low` 需要访问 npm 公告服务，因此由开发者和 GitHub CI 独立执行。涉及性能或真实引擎时追加：

```bash
npm run benchmark
npm run acceptance:ffmpeg
xvfb-run -a npm run test:e2e
npm run probe:microsoft
npm run test:e2e:microsoft
npm run test:e2e:combined
npm run test:e2e:ffmpeg:microsoft
```

依赖安全覆盖固定在 `package.json` 的 `overrides` 中：语言客户端、发布工具和 TypeScript ESLint 解析器分别使用 minimatch `11.0.10`，本地化工具的 glob 使用 `14.0.8`、css-what 使用 `8.1.0`，ESLint 的 minimatch 3 保持原样。开发工具的 cross-spawn 锁定为 `7.1.2`。按使用方定向覆盖，兼容 CI 的 npm 10 和本地 npm 11 锁文件校验。新版匹配器移除了 `makeRe()`；构建补丁把客户端两处仅作有效性判断的调用改为检查解析后的 `set` 是否为空，路径匹配仍由 `match()` 完成。补丁不修改 `node_modules` 或全局原型。升级客户端或覆盖版本时，需同步审查补丁，运行 `dependencyCompatibility.test.ts`、完整质量门和宿主回归，重新生成第三方声明，并核对生产包。

慢速输入的 Extension Host 用例在每次调用 `default:type` 前立即恢复编辑器焦点，并确认字符实际写入夹具源码后再检查语义请求数量和编辑门控计数。不要仅在异步空闲等待前聚焦，因为 Webview 可能在等待期间或两次慢速输入之间才完成聚焦。失败信息同时记录活动文档、光标位置、源码是否修改及目标行。不能只依据计数为零就认定输入抑制成功，也不能放宽运行时断言来掩盖焦点问题。

发布包使用：

```bash
npm run package
```

该命令会再次执行完整 `check`，然后生成本地通用包 `c-insight-<version>.vsix`。正式发布附件使用：

```bash
npm run package:release
npm run package:release:verify
```

输出目录为 `.cache/release-packages/<version>/`，包含 7 个平台专用包、1 个显式命名的 Universal 包和覆盖全部 VSIX 的 `SHA256SUMS`。临时包、平台对应关系、Remote 选包和跨平台验收步骤见[发布打包指南](release-packaging.zh-CN.md)。

新功能或修复先使用可区分的临时 VSIX 文件名供用户验收，不提前迭代正式版本、推送或发布。用户确认功能正确并授权发布后，再提升 `package.json` 与锁文件版本、更新当前文档和对应的中英双语发布说明，按下述流程发布；历史版本说明和带日期的实测数据保留原始含义。

GitHub Release 正文只写功能新增、修复及用户可感知的行为变化，不写文档更新；测试结果和已知限制归入测试指导、案例库及专项文档。发布说明契约检查版本、中英双语、比较链接和未完成占位符，不强制安装校验章节。实际发布仍需执行检查并核验附件；已有发布说明保持原文。

公开仓库的 `.github/workflows/ci.yml` 在 `main` 和 Pull Request 上使用 Node.js 22、clangd 20 与隔离 Extension Host 执行依赖审计和质量门，生成并核验完整平台附件集，并运行主宿主、工程文件、组合视图及两种宏分支专项。正式发布时，先把发布提交推送到 `main` 并等待普通 CI 成功，再创建带说明的 `v<version>` Tag；不要同时推送分支和 Tag。`.github/workflows/release.yml` 只响应与 `package.json` 版本完全一致的 Tag，会再次验证对应的 `docs/releases/v<version>.md`、重新审计、执行 `package:release` 并独立核验，然后将该中英双语文件作为 GitHub Release 正文并附加全部平台包、Universal 与统一校验和。首次或手动发布同样不得提交这些构建产物到 Git。基础端到端夹具同时包含 C 和 C++：根 `compile_flags.txt` 提供 C++17 参数，夹具 `.clangd` 为 `.c` 文件移除该参数并改用 C17。全新 CI 机器没有 clangd 索引缓存；调用层次（Call Hierarchy）断言会在有界时间内定期显式刷新暂时不完整的结果，并在超时时报告实际观察到的调用点，避免把无效语言参数或后台索引尚未完成误判为产品回归。

真实 FFmpeg 验收没有个人机器默认路径：运行 clangd 验收前必须设置 `C_INSIGHT_FFMPEG_ROOT=/path/to/FFmpeg`，运行 Microsoft E2E 前必须设置 `C_INSIGHT_FFMPEG_WORKSPACE=/path/to/FFmpeg`。这两个命令都只在显式请求真实工程验收时运行，不属于普通 PR 的默认门槛。

## 9. 修改不同功能时从哪里开始

| 需求 | 首要入口 | 通常还需修改 |
| --- | --- | --- |
| 新增语义查询 | `analysisService.ts` | 引擎适配器、调度、浏览器（Explorer）、诊断和测试 |
| 修改光标自动刷新 | `contextController.ts`、`cursorRefreshModel.ts` | `navigationDemand.ts`、`cursorSymbolEvidence.ts`、编辑门控、词法目标、可见性与空位置策略测试 |
| 修改引用（References）分类 | `referenceModel.ts` | `referenceExplorer.ts`、导出、用户手册和单测 |
| 修改调用者（Callers）/被调用者（Callees） | `callOccurrenceModel.ts`、`callHierarchyRepository.ts`、`viewRegistry.ts` | 调用点排序与规范节点、固定（Pin）状态、层级工具、关系图（Graph）和会话兼容 |
| 修改类型/包含（Type/Include） | 对应仓库（Repository）和浏览器（Explorer） | 通用层级状态/导出、关系图、缓存失效 |
| 修改代码预览（Code Preview） | `codePreviewProvider.ts` | highlight/range/history/clear guard、CSP 与 E2E |
| 修改关系图（Graph） | `relationshipGraphPanel.ts` | `graphModel.ts`、会话模型（session model）、资源释放测试 |
| 新增配置 | `package.json` | NLS、configuration、用户手册配置表和文档测试 |
| 新增命令 | manifest + 对应 command group | IDs 生成、NLS、菜单、用户手册和命令审计 |
| 修改持久化 | `workspaceSessionModel.ts` | 字节预算、解析兼容、恢复顺序和旧版本测试 |

## 10. 状态所有权与维护约束

- `ClangdManager` 唯一拥有 C Insight 启动的 clangd 进程。
- `AnalysisService` 唯一拥有跨引擎查询路由、调度和请求计时。
- `ViewLifecycle` 唯一拥有共享结果树及代码预览 Webview 注册与释放；`WebviewResultTree` 只持有其视图内事件，`ResultTreeModel` 只拥有展示展开状态。
- `ReferenceExplorer` 唯一拥有引用（References）固定（Pin）和结果状态。
- `CallHierarchyViewState` 唯一拥有调用者（Callers）/被调用者（Callees）共享固定状态。
- `CodePreviewProvider` 唯一拥有 Preview 锁定（Lock）、历史和渲染状态。
- 各仓库（Repository）唯一拥有对应语义请求缓存；关系图（Graph）和树必须共享仓库。
- `WorkspaceSessionManager` 唯一负责串行保存，不能从多个事件直接并发写 workspaceState。
- `RelationshipGraphPanel` 的宿主模型是语义真相；Webview 只拥有画布布局、缩放、折叠和选择。

如果一个改动需要在两个类中同步维护同一布尔状态，通常说明所有权划分出现问题，应先抽取单一状态对象，而不是增加双向事件同步。

## 11. 安全、性能和兼容性检查表

提交前确认：

1. 用户输入、源码和提供程序（Provider）返回值进入 HTML/Mermaid 前已经转义。
2. Webview 动作在扩展宿主重新验证，不能携带任意本地路径执行操作。
3. 新查询支持取消，旧 generation 不会覆盖新结果。
4. 隐藏视图不会触发不需要的自动查询或被包含关系（Included By）扫描。
5. 缓存有尺寸上限，失败 Promise 不被保留，配置/编辑/引擎变化会正确失效。
6. 大量结果受 `maximumNodes`、`maximumDepth`、分页或导出字节预算保护。
7. 固定（Pin）/锁定（Lock）阻止自动更新，但明确的用户命令仍按既定策略生效。
8. 新快照字段向后兼容；无法兼容的 section 单独丢弃，不破坏整个会话。
9. Microsoft 模式只使用公开 API；不依赖未经声明的 cpptools 私有命令。
10. 工作区不受信任时不启动外部进程；进程启动不经过 shell。

## 12. 文档维护规则

- 用户行为或配置变化：更新中英文用户手册、README 摘要和 CHANGELOG。
- 中英文 README 介绍当前功能、操作效果和配置入口；版本演进写入 CHANGELOG 与发布说明。各文档直接陈述结论和可执行限制，删除重复辩解及过时任务状态，保留复现证据、未知项和验收结论。
- 交叉工具链、编译数据库或引擎边界变化：同步更新中英文交叉编译指南以及两份用户手册中的入口说明。
- 架构或文件职责变化：更新本文及 `docs/development/architecture.md`。
- 延期或完成计划项：更新 `docs/planning/roadmap.md`，删除已经过时的备忘描述。
- 性能门槛变化：更新 `docs/validation/performance-baseline.zh-CN.md`。
- 引擎能力或验收变化：更新对应 Microsoft/第三阶段验收文档。
- 每次发布同步提升 `package.json` 与 `package-lock.json` 版本，新增 `docs/releases/v<version>.md` 中英双语说明，并重新打包 VSIX。
- 根目录维护文档与 `docs/` 正文不得使用仅为排版产生的硬换行；运行 `npm run docs:prose` 修复，质量门会阻止回退。
- 生产依赖变化后运行 `npm run third-party:generate`，不要手工编辑生成的 `THIRD_PARTY_NOTICES.md`。
