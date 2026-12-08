# clangd 宏定义与使用处的编码身份一致性

## 1. 诊断范围

关联 [CI-REG-061](historical-issues.zh-CN.md#ci-reg-061)。`2026-12-08` 维护者报告 GB2312／GBK 头文件中的宏从定义处查询引用和调用者为空，从 C 文件使用处查询正常。本轮在 Linux x64、Node.js `24.16.0`、clangd `20.1.2` 和 `18.1.3` 上使用合成工程复现，C Insight 源码基线为 `0.25.0` 的 `5e9e663`。没有读取业务工程，也未修改插件查询、UI、语言服务或编码策略。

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

## 5. 当前处置与后续检查

本轮只诊断并保留可重复探针，未修复生产逻辑、未打临时包、未调整版本或发布。从已验证正常的 C 文件使用处发起查询可作为临时浏览方式。仅修改 VS Code 的解码设置不会使 clangd 的磁盘读取自动变成相同字节布局；本轮每组均从新索引开始，先打开头文件也未消除失配。

后续兼容方案需要分别评估引擎侧一致编码表示，以及插件在保持宏身份前提下从可信使用点查询的降级路径；不把全工程同名文本搜索当成等价语义引用，也不自行转换业务仓库。Windows／Remote 原工程、现场 clangd 版本、引用的包含定义配置，以及 UI 单击／自动查询仍需维护者确认。现有内置索引的解码修复另见 CI-REG-060，不属于同一后端。

## 6. 本次执行记录

`2026-12-08` 执行 `node --check`、上述两个版本探针及 `npm run check`。两个版本各完成 7 个独立工程，正常对照的完整引用位置与 USR 一致断言通过，失配组的“仅定义本身”位置断言通过。完整质量门通过 107 个测试文件、540 条运行时双语消息及构建、文档、ID 和第三方声明检查。本轮不是修复验收；后续生产修复仍需另加相应回归和临时安装包。
