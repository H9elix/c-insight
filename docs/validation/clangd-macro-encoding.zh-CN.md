# clangd 宏定义与使用处的编码身份一致性

## 1. 诊断范围

关联 [CI-REG-061](historical-issues.zh-CN.md#ci-reg-061)。`2026-12-08` 维护者报告 GB2312／GBK 头文件中的宏从定义处查询引用和调用者为空，从 C 文件使用处查询正常。初始诊断在 Linux x64、Node.js `24.16.0`、clangd `20.1.2` 和 `18.1.3` 上使用合成工程复现，C Insight 源码基线为 `0.25.0` 的 `5e9e663`；后续实现共享引用查询的可选兼容路径。两阶段均使用合成工程，不读取业务源码。

探针 [probe-clangd-macro-encoding.mjs](../../scripts/probe-clangd-macro-encoding.mjs) 在独立临时目录生成头文件、ASCII C 文件及单个翻译单元的编译数据库，通过 stdio 直接连接 clangd，不经 VS Code 或 C Insight。头文件包含 `MY_ASSERT_POINT_RET(p)` 和 `OTHER_MACRO`；前者在两个函数中分别使用一次，后者使用一次。头文件的磁盘编码由 `iconv-lite` 生成，LSP `didOpen` 发送相同内容的已解码文本。

## 2. 执行方式

在已安装项目依赖的源码目录运行：

```bash
node scripts/probe-clangd-macro-encoding.mjs
CINSIGHT_TEST_CLANGD20=/usr/bin/clangd node scripts/probe-clangd-macro-encoding.mjs
```

默认使用 `/usr/bin/clangd-20`，可用 `CINSIGHT_TEST_CLANGD20` 指向另一个版本。探针先检查实际版本，每组启动新进程及新索引，结束后清理临时工程；不转换用户源码，不使用或删除工程原有索引。stdout 输出 JSON Lines，包含字节长度、定义偏移、USR、SymbolID、引用数量和索引进度。原始临时路径仅在本地协议中使用，不写入公开证据。

探针等待使用处能返回两个引用并核对后台索引进度；定义处在 `didOpen` 后用 `documentSymbol` 确认 AST 已可查询。对磁盘及 LSP 文本偏移相同的对照组，断言完整引用位置和 USR 相等；其他组记录身份差异，不把将来引擎修复后返回正确结果判为插件回归。

## 3. 实测结果

以下为函数式宏的实际使用点数，`includeDeclaration: false`。两个 clangd 版本结果一致，所有组均观测到 `backgroundIndexProgress: end`：

| 磁盘源码及中文位置 | 查询定义处 | 查询 C 文件使用处 | USR 是否一致 |
| --- | --- | --- | --- |
| ASCII | 2 | 2 | 是 |
| UTF-8，中文在宏之前 | 2 | 2 | 是 |
| GB2312，中文在宏之前 | 0 | 2 | 否 |
| GBK，中文在宏之前 | 0 | 2 | 否 |
| GBK／CRLF，中文在宏之前 | 0 | 2 | 否 |
| GBK，中文在宏之后 | 2 | 2 | 是 |
| GBK，先打开头文件再打开 C 文件 | 0 | 2 | 否 |

数值宏同时复现：正常对照在两处均为一个使用点；身份失配组定义处为零，使用处为一个。宏在头文件中仍能取得悬停，不是没有识别该宏。

开启 `includeDeclaration: true` 时，失配组定义处返回一个位置，即定义本身；不会恢复两个使用点。使用处仍返回两个使用点，没有合并另一身份的定义。因此“视图完全为空”的实际显示还取决于是否包含定义、当前筛选及结果处理；核心证据是使用点缺失，而不是任何配置下总数都必然为零。

## 4. 身份证据与原因

LF／GBK 样例中，头文件磁盘长度为 336 字节，解码后 UTF-8 长度为 346 字节。函数式宏的磁盘名称偏移为 271，LSP 文本偏移为 281。`textDocument/symbolInfo` 返回：

```text
使用处 USR: c:a.h@271@macro@MY_ASSERT_POINT_RET
使用处 ID:  B61EFA6D37538523
定义处 USR: c:a.h@281@macro@MY_ASSERT_POINT_RET
定义处 ID:  4392123FD1DD7978
```

两次查询对应相同宏拼写及源码行，却使用不同身份。已解码文档的定义能被识别，但其身份没有命中磁盘头文件关联的使用点。clangd `20.1.2` 所用 [Clang 宏 USR 实现](https://github.com/llvm/llvm-project/blob/llvmorg-20.1.2/clang/lib/Index/USRGeneration.cpp#L1154-L1170)对非系统头文件宏加入文件名及定义字节偏移，再追加宏名；[位置生成](https://github.com/llvm/llvm-project/blob/llvmorg-20.1.2/clang/lib/Index/USRGeneration.cpp#L24-L46)直接使用文件偏移。系统头文件宏有不包含位置信息的分支，不能把这个构造方式泛化到所有符号。

这确认了 clangd 非 UTF-8 磁盘源码与 Unicode 文档覆盖层之间的宏身份兼容问题。C Insight 的 `AnalysisService.references()` 将 clangd 引用结果转换为位置；宏调用者的 `referenceBasedIncoming()` 以所选宏位置请求同一个引用接口，再映射所属函数。因此底层没有使用点时，两个视图会同步缺失。裸协议复现排除了调用树 UI、分组或插件后处理作为本样例的根因，不等于已经证明插件所有编码路径均没有问题。

维护者提供的现场偏移表中，UTF-8 偏移小于 GBK 偏移，与仅增加汉字编码字节数的解释方向相反。本机实测为增加 10 字节；现场数字需重新核对原始文件、换行和测量对象，不能用未核实的偏移数字代替本轮 USR 实证。

## 5. 插件兼容与配置

`cInsight.clangd.macroEncodingFallback` 为资源级布尔配置，默认 `false`。共享 `AnalysisService.references()` 先请求原始结果，再检查已打开且已保存的宏定义。磁盘文本须可按 GB 系编码严格解码并与编辑器文本一致；只有宏名偏移与 UTF-8 偏移不同才提示或兼容。单文件检查上限为 8 MiB，最多保留四个版本化文件缓冲区；普通符号不读盘，关闭配置不发兼容 RPC。同一窗口会话对工作区最多提示一次，可持久忽略；一键开启写入当前工程范围，不写用户全局设置。

开启时，在同一 clangd 连接中以独立 UUID URI 打开临时内存头文件，包含原文件并在 `#if 0` 中引用宏名。核对原宏 USR 的 UTF-8 偏移分量、锚点的磁盘 USR 和准确的定义文件／名称范围后查询引用；合并原始结果，保留头文件内的真实引用，并按包含定义选项去重和过滤。未生效分支中的锚点不贡献实际引用，不占用引用结果配额。临时文档不写磁盘、不打开编辑器，诊断和位置在语言客户端与 C Insight 边界过滤。

探测串行执行；相同宏的引用和调用者查询共享任务，各观察者独立取消。兼容 RPC 经过现有调度器和计时，不在外层占用调度槽。总超时 10 秒，成功缓存最多 32 个宏及合计 20,000 个位置；超预算只是不缓存，不截断查询。源文件、编译配置、引擎会话和索引提交变化使缓存失效，不自动查询或刷新固定／隐藏视图。未保存定义、身份核对失败或超时保留原始结果，在集中可靠性状态中说明；取消或过期请求不提交旧结果。

现有内置索引的解码修复另见 CI-REG-060，不属于同一后端。该兼容不转换源码、不改变 clangd 的一般编码处理，也不让原生 VS Code 引用入口自动采用插件补全结果。

## 6. 本次执行记录

首次诊断于 `2026-12-08` 执行 `node --check`、上述两个版本探针及 `npm run check`。两个版本各完成 7 个独立工程，正常对照的完整引用位置与 USR 一致，失配组仅返回定义本身。该阶段质量门通过 107 个测试文件、540 条运行时双语消息及构建、文档、ID 和第三方声明检查。

兼容实现于同日通过 26 个定向测试，以及 VS Code `1.130.0`／clangd `20.1.2` 和 VS Code `1.95.0`／clangd `18.1.3` 两组宿主测试：每组八个场景、每个场景两个宏，GB 系编码前置中文组的函数式宏恢复 2 个引用、数值宏恢复 1 个，调用者同步恢复；正常对照结果不变且不探测，含空格路径也通过。原有主宿主回归通过。`npm run check` 通过 109 个测试文件、547 条运行时双语消息及其他质量门。先交付 `0.25.0` 宏编码兼容临时包；维护者于 `2026-12-09` 接受构建并授权以 `0.25.1` 发布，未提供本轮逐项现场或性能数据。

生产兼容路径的自动测试入口：

```bash
node --test --test-isolation=none dist/test/unit/macroEncoding.test.js dist/test/unit/macroEncodingFallback.test.js
xvfb-run -a npm run test:e2e:macro-encoding
CINSIGHT_TEST_CLANGD20=/usr/bin/clangd C_INSIGHT_VSCODE_TEST_VERSION=1.95.0 xvfb-run -a npm run test:e2e:macro-encoding
```

宿主测试创建临时合成工程并清理，使用独立 VS Code 用户数据；请求总并发设为 1，核对 GBK 的 C17／C++17、GB2312／CRLF、GB18030、UTF-8、ASCII、中文后置及含空格路径的引用、包含定义及宏调用者。URI 对比规范化百分号转义和 Windows 盘符路径，避免把相同文件的编码表示误判为另一个定义。通知交互、WSL／SSH 目标配置和原业务工程按目标环境清单核对。

## 7. 正式发布

维护者于 `2026-12-09` 接受临时构建。同提交 `d01eb30` 的[第二次主干 CI](https://github.com/H9elix/c-insight/actions/runs/48300972772/attempts/2)全部成功，包含新增宏身份回归，随后推送指向该提交的 `v0.25.1` 注释标签。[GitHub Release](https://github.com/H9elix/c-insight/releases/tag/v0.25.1)及[Marketplace 自动发布](https://github.com/H9elix/c-insight/actions/runs/48304556763)成功，7 个平台包和 Universal 全部下载并通过平台、版本、CRC、原生资源、WASM 和 SHA-256 检查；商城下载与 GitHub 附件逐字节一致。

本次未更改已验收的运行逻辑或默认关闭策略。首轮组合主题页初始化失败及重跑结果保留在 CI-REG-045，发布门与权限证据见 CI-REG-046；不将该次测试页超时归为宏编码身份缺陷。
