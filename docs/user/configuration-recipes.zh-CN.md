# C Insight 场景化配置推荐

想确认某个平台启用了哪些代码，优先用 **clangd** 配合该平台的编译数据库。没有编译环境，或者想对照多个平台的实现，先用**内置索引**。如果已经用 Microsoft C/C++ 配好了工程，也可以直接复用。

## 1. 按需求选配置

| 如果你的工程或使用习惯是…… | 从这里开始 |
|---|---|
| 有编译数据库，或需要区分 C++ 重载、模板和继承关系 | [2.1 用真实编译参数分析](#compile-db) |
| 同一套嵌入式源码，需要确认某块板卡实际启用的分支 | [2.2 分析指定平台](#target) |
| 刚下载源码或 SDK，没有编译环境 | [2.3 直接阅读源码](#quick-start) |
| 多个平台共用一套基线，切换平台要清理并重新编译 | [2.4 跨平台浏览](#multi-platform) |
| 已配置 Microsoft C/C++，希望沿用它的分析结果 | [2.5 复用已有环境](#microsoft) |
| 旧文件是 GBK，新文件希望保持 UTF-8 | [3.1 内置索引混合编码](#mixed-encoding) |
| clangd 能在宏使用处查到引用，在定义处却查不到 | [3.2 宏定义编码回退](#macro-encoding) |
| 工程小，希望更快看到结果；或工程大，移动光标时卡顿 | [4.1 调整跟随速度](#follow) |
| 远程服务器资源紧张，想减少并发查询 | [4.2 限制并发](#remote) |
| 内置索引跳过大文件、预算不足，或收录了大量源码副本 | [4.3 处理跳过文件](#limits) · [4.4 缩小扫描范围](#exclude) |
| 喜欢 Source Insight 式联动，想追踪结构体成员、查找写入位置或减少启动恢复 | [5. 按浏览习惯调整](#browsing) |
| 多平台嵌入式 C 工程，混合编码，经常通过 WSL 或 SSH 阅读 | [6. 可直接使用的组合示例](#embedded-example) |

**怎么使用这些示例：**

1. 单文件夹工程打开工程根目录的 `.vscode/settings.json`。在 WSL 或 SSH 窗口中，修改远端工程的工作区设置。多根工作区可在 `.code-workspace` 的 `settings` 中配置；编码回退还可按文件夹设置。
2. 从第 2 节选一套基础配置。只把需要的键值合并到已有的 JSON 对象中，同名键修改原值。第 3～5 节按需选用；第 4.1 节的两套参数二选一。
3. 切换 `cInsight.engine` 后执行“开发人员：重新加载窗口”（Developer: Reload Window）。打开一个常用的 C/C++ 文件，在“工程诊断”（Project Diagnostics）中检查引擎、编译参数或索引覆盖情况。

示例只列与场景相关的设置。删除某个工作区设置后，会沿用其他生效范围的值或默认值。查看全部参数、默认值和范围，请见[中文用户手册第 11 章](user-guide.zh-CN.md#configuration)。

## 2. 选择分析引擎

<a id="compile-db"></a>

### 2.1 有编译数据库，希望定义和调用关系更准确

如果工程已经生成 `build/compile_commands.json`，建议使用 clangd，尤其是依赖宏、重载或模板区分同名符号的工程。

```json
{
    "cInsight.engine": "clangd",
    "cInsight.compileCommandsDir": "build"
}
```

`cInsight.compileCommandsDir` 填写数据库所在的**目录**。相对路径从第一个工作区根目录算起，直接写 `build`，不要写 `${workspaceFolder}/build`。如果工程只有一份数据库，且插件已经自动找到，可以省略此项。保留默认开启的后台索引，便于查询跨文件引用。

**检查方法：** 打开一个实际参与构建的 `.c` 或 `.cpp` 文件，确认工程诊断显示的数据库路径正确，当前文件有直接匹配的编译命令。头文件通常没有独立条目。

<a id="target"></a>

### 2.2 嵌入式工程，需要确认某个平台实际启用的代码

如果要分析板卡 A 的行为，选择板卡 A 的编译数据库。下例假设其目录为 `build/platform_a`，使用 Arm 裸机工具链。

```json
{
    "cInsight.engine": "clangd",
    "cInsight.compileCommandsDir": "build/platform_a",
    "cInsight.clangd.arguments": [
        "--query-driver=/opt/toolchain/bin/arm-none-eabi-gcc,/opt/toolchain/bin/arm-none-eabi-g++"
    ]
}
```

先检查数据库中的平台宏、头文件路径和生成的配置头文件是否属于板卡 A。如果 clangd 需要查询交叉编译器的默认搜索路径，再添加 `--query-driver`，只列出本机或远端实际使用且可信的编译器绝对路径。

嵌入式 Linux 的 `--sysroot`、`-I`、`-D` 等属于编译参数，应由数据库或 `.clangd` 的 `CompileFlags` 提供。详见[交叉编译与嵌入式工程配置](cross-compilation.zh-CN.md)。

<a id="quick-start"></a>

### 2.3 没有编译环境，想直接阅读源码

在 Windows 上阅读 Linux 源码、临时查看第三方 SDK，或刚下载尚未构建的工程时，选择内置索引（Built-in Index）即可。

```json
{
    "cInsight.engine": "builtin"
}
```

首次打开 C/C++ 文件后，单击状态栏的“未建立索引”，选择“建立索引”。无需安装编译器或生成编译数据库。要追踪复杂重载、宏展开或只在编译命令中定义的符号时，优先使用 [clangd](#compile-db)。

<a id="multi-platform"></a>

### 2.4 多个平台共用一套源码，希望同时阅读不同分支

如果只想对比各平台的实现，不想每切换一次平台就清理并重新构建，建议用内置索引。各平台源码分目录存放时，再将“引用”（References）按目录分组。

```json
{
    "cInsight.engine": "builtin",
    "cInsight.references.groupBy": "directory",
    "cInsight.references.autoExpandGroups": false
}
```

例如，下面两处 `init_bus` 的调用可能同时出现在内置索引的结果中：

```c
#ifdef PLATFORM_A
    init_bus(BUS_A);
#else
    init_bus(BUS_B);
#endif
```

按目录分组只按文件路径归类，同一文件中的两个分支仍在同一组。要确认板卡 A 实际编译了哪一处，使用[指定平台的编译数据库](#target)。

<a id="microsoft"></a>

### 2.5 已经配置好 Microsoft C/C++，希望复用已有环境

```json
{
    "cInsight.engine": "microsoft",
    "cInsight.microsoft.callersMode": "references"
}
```

保持 Microsoft C/C++ 的 IntelliSense 启用。沿用该扩展的 `c_cpp_properties.json` 或 `C_Cpp.default.*` 设置；`cInsight.compileCommandsDir` 不会替它选择数据库。

“调用者”（Callers）默认从引用位置推断所在函数。建议先保留 `references`；确实需要比较 Microsoft 原生传入调用且该工程运行稳定时，再试用 `native`。

## 3. 处理混合编码

<a id="mixed-encoding"></a>

### 3.1 内置索引跳过旧 GBK 文件，新文件仍要用 UTF-8

如果旧的 GBK、GB2312 或 GB18030 文件只有少量中文注释，自动识别可能缺少判断依据。建议在使用内置索引的工程中开启 GB18030 回退。

```json
{
    "cInsight.engine": "builtin",
    "cInsight.builtin.gb18030Fallback": true,
    "files.encoding": "utf8",
    "files.autoGuessEncoding": true
}
```

`files.encoding` 和 `files.autoGuessEncoding` 是 VS Code 设置，分别控制默认编码和打开文件时的编码猜测。如果已有合适的编辑器设置，只需增加 `cInsight.builtin.gb18030Fallback`。

对没有手动规则、字节顺序标记（BOM）或 UTF-16 特征的文件，内置索引先校验全文是否为 UTF-8，失败后再尝试 GB18030，并检查重新编码能否还原原始字节。此过程不转换源码。

**如何确认生效：** 执行“C Insight：更新内置索引”，在“工程诊断 → 内置索引”检查跳过文件及 GB18030 回退数量。

| 看到的现象 | 建议操作 |
|---|---|
| 用户设置中已开启回退，工程内仍未生效 | 检查工作区或文件夹的 `.vscode/settings.json` 是否显式设为 `false`，并检查文件是否已有手动编码规则。 |
| 只有几个文件解码失败 | 单击跳过的文件，选择“指定索引编码…”。多个文件可通过“批量处理跳过的文件…”统一指定。 |
| 文件已入库，但中文显示错误 | 两种编码都合法时会优先选择 UTF-8。通过“为工程源码指定索引编码…”指定真实编码。 |
| 文件含 GB18030 四字节字符 | 指定 GB18030，避免误用 GBK 或 GB2312。 |

手动规则保存在当前工作区。要撤销，可在“管理已指定的索引编码…”中选择“恢复自动判断”。详见[指定索引编码](builtin-index.zh-CN.md#35-指定索引编码)。

<a id="macro-encoding"></a>

### 3.2 clangd 在宏使用处能找到引用，在定义处却查不到

如果宏定义所在的 GB 系编码文件在宏之前有中文，且 C Insight 提示宏编码偏移不一致，可在该工程开启：

```json
{
    "cInsight.engine": "clangd",
    "cInsight.clangd.macroEncodingFallback": true
}
```

保存文件后，从宏定义处重新查询“引用”和“调用者”，与使用处的结果对照。兼容查询会增加开销，建议只在遇到上述问题时启用。它只处理 clangd 的宏身份匹配，不会改变内置索引的文件解码方式。

## 4. 根据实际负载调整

<a id="follow"></a>

### 4.1 想更快看到结果，或减少移动光标时的查询

光标停稳后，C Insight 默认等待 200 毫秒开始基础查询。基础查询完成后，如果可见视图需要引用或首层调用数量，再额外等待 600 毫秒。先判断是希望更早看到结果，还是希望略过快速移动时经过的符号。

**小工程，优先响应速度：** 缩短两段等待时间，自动展开已加载的引用分组。快速移动时可能发起更多请求。

```json
{
    "cInsight.followCursorDelay": 100,
    "cInsight.followCursorDetailsDelay": 300,
    "cInsight.references.autoExpandGroups": true,
    "cInsight.callHierarchy.defaultDepth": 1
}
```

**大工程，优先减少自动查询：** 延长等待时间，把“调用者”和“被调用者”（Callees）的新根节点保持折叠，按需展开。每页显示的引用从 200 条减至 100 条，减少单次渲染量。

```json
{
    "cInsight.followCursorDelay": 350,
    "cInsight.followCursorDetailsDelay": 1000,
    "cInsight.references.pageSize": 100,
    "cInsight.callHierarchy.defaultDepth": 0
}
```

如果停在同一符号上手动查询也很慢，延长等待时间不会加快引擎。先到“工程诊断 → 运行性能”查看耗时和取消次数，再决定是否调整并发。

<a id="remote"></a>

### 4.2 SSH 服务器资源紧张，多个视图同时查询时负载高

服务器有明显资源压力时，可以把请求总并发从 8 降到 4，其中后台详情请求从 2 降到 1。下面还关闭了调用树的会话恢复，减少重新打开工作区时的查询。

```json
{
    "cInsight.followCursorDelay": 400,
    "cInsight.followCursorDetailsDelay": 1200,
    "cInsight.analysis.maximumConcurrentRequests": 4,
    "cInsight.analysis.maximumBackgroundRequests": 1,
    "cInsight.callHierarchy.defaultDepth": 0,
    "cInsight.references.pageSize": 100,
    "cInsight.session.restoreCallHierarchy": false
}
```

这限制的是 C Insight 发起的分析请求，不是 clangd 的索引线程数。并发过低会延长排队时间。仅仅使用 WSL 或 SSH，无需降低并发。

<a id="limits"></a>

### 4.3 内置索引跳过大文件，或索引模型预算不足

先到“工程诊断 → 内置索引 → 已跳过的文件”查看原因，再选对应操作。

| 原因 | 优先操作 |
|---|---|
| 只有个别文件超过默认的 2 MiB | 为这些文件单独放宽大小上限，保留工程默认值。 |
| 大量必需的文件超过 2 MiB | 按实际大小提高 `cInsight.builtin.maximumFileSize`，例如调至 4 MiB。 |
| 模型预算不足，确有文件未纳入 | 先[排除无关目录](#exclude)，再按“查看索引预算建议”调整 `cInsight.builtin.maximumIndexSize`，默认 256 MiB。 |
| 预算接近上限，但没有文件因此被跳过 | 保留当前预算。 |

以下示例适用于两种上限都需要提高的工程。只有一种受限时，只改对应项。

```json
{
    "cInsight.builtin.maximumFileSize": 4,
    "cInsight.builtin.maximumIndexSize": 512
}
```

索引预算按序列化模型大小计算，实际内存占用可能更高。调整后再次检查跳过文件清单，确认目标文件已纳入。

<a id="exclude"></a>

### 4.4 工程中有旧构建目录、备份或重复源码

如果只想让内置索引跳过无关副本，可以按工程相对路径排除。下面保留默认的两条规则，再排除备份和旧产物目录。

```json
{
    "cInsight.builtin.exclude": [
        "**/.git/**",
        "**/node_modules/**",
        "**/backup/**",
        "**/build-old/**",
        "**/output/**"
    ]
}
```

先确认目标目录中没有仍需查询的生成头文件或源码。根据你想隐藏的位置选择设置：

| 想要的效果 | 设置 | 匹配方式 |
|---|---|---|
| 在“工程文件”中隐藏，同时从内置索引扫描中排除 | `files.exclude` | VS Code 文件排除规则 |
| 只缩小内置索引扫描范围 | `cInsight.builtin.exclude` | 相对工作区根目录的 glob 通配模式 |
| 让遵循排除规则的文本搜索跳过某些目录 | `search.exclude` | VS Code 搜索排除规则 |
| 从“引用”结果中隐藏某类路径 | `cInsight.exclude` | 路径片段，例如 `/generated/`，不是 glob |

如果文件已经入库却看不到某些引用，检查 `cInsight.exclude`。它默认过滤包含 `/build/`、`/generated/` 和 `/third_party/` 的引用路径。

<a id="browsing"></a>

## 5. 按浏览习惯调整

### 5.1 喜欢 Source Insight 式的联动浏览

如果常把代码预览、调用者和引用放在一起，想在光标停稳后直接看到第一层结果，可以使用：

```json
{
    "cInsight.followCursor": true,
    "cInsight.followCursorDelay": 150,
    "cInsight.followCursorDetailsDelay": 400,
    "cInsight.references.groupBy": "file",
    "cInsight.references.autoExpandGroups": true,
    "cInsight.callHierarchy.defaultDepth": 1,
    "cInsight.documentSymbols.followEditorCenter": true,
    "cInsight.projectFiles.followActiveEditor": true
}
```

“文档符号”（Document Symbols）跟随编辑器中心，“工程文件”（Project Files）跟随当前文件。若引用分组太多，可以只把 `cInsight.references.autoExpandGroups` 改为 `false`，保留其他联动。

### 5.2 经常追踪同一结构体不同变量的成员访问

例如查询 `st->codecpar->sample_rate` 时，想先看从 `st` 出发、访问路径也相同的位置：

```json
{
    "cInsight.callHierarchy.classifyMemberCallers": true
}
```

“调用者”会尝试将结果分为当前变量、其他变量或成员路径、无法确定变量实例三组。它依据源码中的根变量声明和访问路径分类，不能据此断定两个指针运行时指向同一对象。分类会增加分析开销，默认关闭。

### 5.3 关心变量在哪里被修改

```json
{
    "cInsight.references.groupBy": "type",
    "cInsight.references.autoExpandGroups": true
}
```

在“引用”中先查看写入和读写分组，再检查取地址等可能间接修改变量的位置。引用类型包含语法推断，排查指针或引用参数带来的修改时，还需阅读对应函数。

### 5.4 打开工作区时不希望恢复上次的调用树和关系图

如果希望保留其他浏览状态，只关闭这两项：

```json
{
    "cInsight.session.restoreCallHierarchy": false,
    "cInsight.session.restoreRelationshipGraph": false
}
```

调用树恢复会重新查询，关系图恢复的是静态快照。如果只是想减少启动查询，先关闭调用树恢复即可。

若每次打开都想从空白浏览状态开始，改用下面这一项。它控制 C Insight 的浏览会话，不会关闭分析引擎或删除已有内置索引。

```json
{
    "cInsight.session.restore": false
}
```

<a id="embedded-example"></a>

## 6. 组合示例：多平台嵌入式 C 工程，混合编码，远程阅读

假设工程同时维护多个平台，旧文件为 GBK，新文件为 UTF-8。平时通过 WSL 或 SSH 阅读源码，常开“代码预览”（Code Preview）、“调用者”和“引用”，希望保留首层调用点，又不想在每次移动光标时立即加载详情。

```json
{
    "cInsight.engine": "builtin",
    "cInsight.builtin.gb18030Fallback": true,
    "files.encoding": "utf8",
    "files.autoGuessEncoding": true,

    "cInsight.followCursorDelay": 300,
    "cInsight.followCursorDetailsDelay": 800,

    "cInsight.references.groupBy": "file",
    "cInsight.references.pageSize": 200,
    "cInsight.references.autoExpandGroups": false,
    "cInsight.callHierarchy.defaultDepth": 1,
    "cInsight.callHierarchy.classifyMemberCallers": false
}
```

如果此前没有改过引用和调用树的设置，可以省略最后五项，它们与默认值一致。先保留默认的索引预算和请求并发，再用三个动作检查效果：

1. **验证编码。** 不打开一个带少量中文注释的 GBK 头文件，从 `.c` 文件查询其中的宏，检查能否定位到定义并正确预览中文。
2. **验证覆盖范围。** 找一个分别在两个平台目录中调用的公共函数，查看两处引用是否都出现。漏掉某个目录时，先检查[排除规则](#exclude)和[跳过文件](#limits)。
3. **验证响应。** 连续浏览几个符号后停在一个常用函数上，观察首层调用点和引用加载。如果仍觉得查询过多，先把 `cInsight.callHierarchy.defaultDepth` 改为 `0`；如果等待偏长，试着把两段延迟恢复为默认的 200 和 600 毫秒。

日常阅读使用这套配置。排查“这条调用在目标板上会不会被编译进去”时，切换到[指定平台的 clangd 配置](#target)，并核对对应源文件的编译命令。
