# 平台专用包与 Universal 发布

## 1. 发布附件与平台选择

每次正式发布生成下列 8 个 VSIX，使用同一份源码、版本和功能配置：

| 文件名中的平台 | 安装目标 | 内置搜索程序目录 |
| --- | --- | --- |
| `win32-x64` | Windows x64 | `win32-x64` |
| `win32-arm64` | Windows ARM64 | `win32-arm64` |
| `linux-x64` | Linux x64，包括对应 WSL／SSH 宿主 | `linux-x64` |
| `linux-arm64` | Linux ARM64 | `linux-arm64` |
| `linux-armhf` | Linux 32 位 ARM | `linux-arm` |
| `darwin-x64` | macOS Intel | `darwin-x64` |
| `darwin-arm64` | macOS Apple Silicon | `darwin-arm64` |
| `universal` | 使用已有跨平台资源的通用安装包 | 全部 12 种资源 |

文件名统一为 `c-insight-<version>-<platform>.vsix`。所有 VSIX 的 SHA-256 放在同一个 `SHA256SUMS` 中。平台专用包写入 VS Code 官方 `TargetPlatform` 元数据，并且只包含对应搜索程序；Universal 不设置平台限制。`linux-armhf` 是发布目标名称，而运行时的 `process.arch` 是 `arm`，所以包内必须保留 `linux-arm/rg` 路径。

Universal 保留当前锁定依赖中的 Darwin、Linux 和 Windows 全部 12 份资源，包括没有独立发布目标的架构。它不额外提供纯浏览器版扩展、Alpine 专用二进制或新的分析引擎能力。具体可安装平台以 VS Code 与内置程序的系统要求为准。

按扩展实际运行的宿主选包，而不是按显示界面的电脑选包：Windows 本地开发使用 Windows 包，Windows 连接 x64 WSL 使用 `linux-x64`，SSH 连接 ARM64 Linux 使用 `linux-arm64`。无平台后缀的 `c-insight-<version>.vsix` 是本地通用打包命令的产物，也保留完整资源。

## 2. 构建命令

```bash
npm ci
npm run package:release
npm run package:release:verify
```

`package:release` 先执行一次完整 `npm run check`，再生成并核验附件；默认写入 `.cache/release-packages/<version>/`。`package:release:verify` 不重新构建，独立检查已经生成或下载到该目录的附件。两个命令均可通过 `--out-dir` 指定另一目录。

交付临时包时使用可区分的目录和文件后缀，不改变正式版本：

```bash
npm run package:release -- --out-dir .cache/release-packages/platform-preview --suffix platform-packages-preview
npm run package:release:verify -- --out-dir .cache/release-packages/platform-preview --suffix platform-packages-preview
```

已有完整构建和质量门结果时，CI 直接执行 `node scripts/package-release.mjs`，避免为每个平台重复跑测试。单个本地通用包仍可执行 `npm run package`。

## 3. 打包与校验约束

`release-targets.mjs` 是平台、原生程序清单和命名规则的唯一来源。打包器通过 `@vscode/vsce` 的公开 API 获取生产文件清单，将公共资源复制到临时目录，再逐个平台放入对应的原生程序。它不删除或改写工作副本的 `dist/ripgrep`，不把 `node_modules`、录屏、未列入生产清单的文件和本地缓存带入 VSIX。开发依赖 `jszip` 仅用于构建检查，不进入扩展运行时。

每个归档完成后检查：

1. 8 个文件名及版本、发布者和安装目标正确，Universal 不带目标限制。
2. ZIP 内容通过 CRC 校验，生产入口、匹配线程、图标字体、说明文件和许可证完整。
3. 专用包只有对应的一份搜索程序，Universal 保留全部 12 份；每份程序与锁定依赖的 SHA-256 一致，非 Windows 程序保留执行权限。三个 WASM 同样直接对照锁定依赖，校验下载包无需先构建本地 `dist`。
4. 所有包的公共内容一致，原生许可证与依赖原文一致。
5. `SHA256SUMS` 恰好覆盖所有 VSIX，无缺项、重复或不匹配；输出目录中的无关 VSIX 会使检查失败，而不是被自动删除。

`test/unit/releasePackaging.test.ts` 使用隔离合成资源生成真实 VSIX，覆盖目标映射和临时命名、工作副本保留、额外或损坏的搜索程序、丢失的资源与权限、错误平台标记、公共内容变化和校验清单不完整等情况。普通 CI 另外使用真实生产资源生成全套附件。

## 4. 发布与安装验收

先推送 `main` 并等待 CI 成功，再推送带注释的版本 Tag。Release 工作流重跑审计和质量门，生成 8 个 VSIX、核验全部附件，再一次性附加到 GitHub Release。下载全部附件后执行独立校验；在 Linux 上也可对下载目录运行 `sha256sum -c SHA256SUMS`。不要把生成的 VSIX 或校验文件提交到 Git。

归档检查可在一台构建机完成，但不代表已经执行其他操作系统的程序。发布前后按可用环境检查：安装匹配宿主的平台包，执行一次工作区搜索、结果预览和替换撤销；再用同版本 Universal 验证相同路径。Linux 包需在解压后执行内置 `rg --version`，WSL／SSH 场景确认实际安装位置。Windows、macOS 与 ARM 的真实执行和安装检查需在对应系统完成。

GitHub Release 与 Marketplace 是两个发布目标。Release 成功后会自动触发下一节所述 Marketplace 发布任务，上传同一批平台包及 Universal，不重新打包。商城会根据安装目标选择平台包；WSL／SSH 根据远程扩展宿主的平台选择，而不是桌面操作系统。平台分发机制见 [VS Code 官方发布文档](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platform-specific-extensions)。

## 5. Marketplace 可信身份认证

`.github/workflows/marketplace-publish.yml` 的界面名称为 **Marketplace publishing**。从 `main` 手动触发时只运行认证任务：申请 GitHub OIDC 身份，向 Marketplace 交换 H9elix 的短期凭据，再通过 `vsce verify-pat H9elix` 只读检查发布者访问。名称中的 `verify-pat` 是工具通用验证入口，此处使用临时 OIDC 凭据，不创建或保存长期 PAT。手动认证与自动上传为两个独立任务。

在 Marketplace 发布者 H9elix 的 **Trusted Publishing → Create** 中填写：

| 字段 | 值 |
| --- | --- |
| Policy name | `C Insight GitHub Actions` |
| Repository owner | `H9elix` |
| Repository | `c-insight` |
| Workflow | `marketplace-publish.yml` |
| Environment | 留空 |

Workflow 只填写文件名，不填写 `.github/workflows/` 前缀；Environment 对应 GitHub 的命名部署环境，不是操作系统。策略建立后，将同名工作流推送到 `main`，在 GitHub **Actions → Marketplace publishing → Run workflow** 中选择 `main` 运行只读认证。也可在具备仓库 Actions 写入权限的终端执行：

```bash
gh workflow run marketplace-publish.yml --ref main --repo H9elix/c-insight
```

手动认证成功日志显示 `Trusted Publishing authentication and publisher access verified for H9elix. No extension was uploaded.`，表示可信凭据交换和发布者访问已通过。验证命令 `npm run marketplace:auth:check` 必须在授权的 GitHub Actions 中运行，不能用 WSL 本地环境模拟真实认证。

凭据只在该次任务的进程内存和子进程环境中使用，不写入文件、GitHub Secrets 或命令参数；日志先屏蔽短期凭据，并只保留安全的失败阶段与 HTTP 状态。`scripts/verify-marketplace-auth.mjs` 复用锁定的 `@vscode/vsce@4.1.0` 内部 OIDC 交换入口，升级该依赖时需审查适配器。交换请求必须包含 `api-version=7.2-preview.1` 并使用 FederatedToken 认证头，向 GitHub 请求身份时仍使用 Bearer；旧版发布工具的同类 HTTP 400 见 [CI-REG-046](../validation/historical-issues.zh-CN.md#ci-reg-046)。`marketplaceAuthentication.test.ts` 覆盖真实 SDK 的合成请求、仓库／分支／工作流校验、只读命令、凭据隔离、日志脱敏及失败传播。政策配置和短期凭据机制见[微软可信发布说明](https://developer.microsoft.com/blog/trusted-publishing-visual-studio-marketplace/)。

## 6. GitHub Release 后自动发布到 Marketplace

`Marketplace publishing` 通过 `workflow_run` 监听 **Release** 工作流成功完成，不依赖 `release.published` 事件。GitHub 默认令牌创建的 Release 通常不会再次触发普通事件工作流；`workflow_run` 可接续完成任务，并使用默认分支的可信工作流身份，沿用现有的 `marketplace-publish.yml` 策略。见 [GitHub 事件说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)和[工作流触发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)。

自动任务从 `main` 检出发布脚本，不执行触发方提供的代码。脚本仅接受本仓库 `.github/workflows/release.yml` 的成功标签推送，要求运行提交与当前稳定版本 Tag 一致且属于主干历史，再读取已公开的非草稿、非预发布 Release。8 个包及 `SHA256SUMS` 下载后必须通过平台、版本、发布者、CRC、原生程序、权限和完整校验和检查，之后才交换短期凭据并上传。

上传复用一份短期凭据，在进程环境中传给 `vsce publish --packagePath`，不放入参数或文件；子进程不接收 GitHub API 和 OIDC 请求凭据。平台来自每个文件的 VSIX 元数据，不重新构建。Marketplace 完成验证及分发后，内置扩展管理器会匹配宿主平台。

若部分上传失败，在对应 **Marketplace publishing** 运行中选择 **Re-run failed jobs**，同版本已存在的目标会跳过，补传其余目标。若主干版本已经前进，旧版本重跑会因提交／版本不一致而停止，应先按具体运行核对，不降低守卫。GitHub Release 发布成功不等于商城已经可下载，发布交付仍需分别核对 Actions 上传结果与商城实际版本。

若操作连接调用重试 API 返回 403，可由维护者在 GitHub 网页使用有 Actions 写权限的账户执行 **Re-run jobs → Re-run failed jobs**。操作连接的重试权限与工作流中的 Marketplace OIDC 发布权限分别管理，不需要为此重建 Release。

`marketplacePublication.test.ts` 覆盖可信上下文、成功运行与 Tag 绑定、正式附件清单及 URL、先校验后取凭据、全平台命令、环境隔离和脱敏失败。真实上传仅在获授权的发布中执行。

## 7. 自动发布验证记录

`2026-11-29`，`0.24.1` 首次执行完整自动链路：[主干 CI](https://github.com/H9elix/c-insight/actions/runs/46167325234)、[GitHub Release](https://github.com/H9elix/c-insight/actions/runs/46167747484)及 [Marketplace publishing](https://github.com/H9elix/c-insight/actions/runs/46167853421) 均成功。发布提交为 `46c78f1`，随后才推送 `v0.24.1` 注释标签；GitHub 正文与版本化说明一致，保留原样的 0.24／0.23 双语功能概述。

下载的 8 个 GitHub VSIX 和 `SHA256SUMS` 通过独立归档、目标、原生资源、权限及 SHA-256 检查，全部文件同时匹配 GitHub 公布的摘要；Linux x64 包内程序执行 `rg --version` 成功。Marketplace 的 8 个直接安装包下载端点均返回对应 `0.24.1`，解码 HTTP 压缩后逐字节匹配 GitHub 附件，版本、发布者和目标标记一致。商城公开目录与自动上传任务分别核验，不以其中一个代替另一个。

## 8. 0.25.0 内置索引发布记录

`2026-12-07`，内置索引经维护者验收后合回 main，发布提交 `8ac4070` 的[主干 CI](https://github.com/H9elix/c-insight/actions/runs/47857069493)成功后才推送 `v0.25.0` 注释标签。[Release](https://github.com/H9elix/c-insight/actions/runs/47858933726)成功生成 7 个平台专用 VSIX、Universal 和统一 `SHA256SUMS`；正文与双语说明一致，保留 0.24／0.23 功能概述。正式附件的 CRC、平台、原生资源／权限、WASM、公共载荷、代码和摘要验证通过，Linux 包内 `rg --version` 成功。

首轮[商城任务](https://github.com/H9elix/c-insight/actions/runs/47859279746/attempts/1)因独立校验依赖本地 `dist` 而在取凭据前停止，未上传。`b6cc76c` 改为直接对照锁定依赖中的 WASM，并增加无本地构建目录及有效头部篡改测试；[修复提交 CI](https://github.com/H9elix/c-insight/actions/runs/47860348898)成功。正式 Tag 和安装包保持不变。

`2026-12-08`，维护者在网页重试后，[第二次商城任务](https://github.com/H9elix/c-insight/actions/runs/47859279746/attempts/2)成功。8 个商城下载端点全部返回 `0.25.0`，解码 HTTP 压缩后的 VSIX 与 GitHub 正式附件逐字节一致；实际版本、发布者、CRC 和 SHA-256 均核验通过。GitHub 当前正文、全部附件大小及公布摘要也匹配验证结果。重试权限及回归证据见 [CI-REG-046](../validation/historical-issues.zh-CN.md#ci-reg-046)。

## 9. 0.25.1 宏编码兼容发布记录

`2026-12-09`，维护者验收宏编码兼容临时构建后授权发布。发布提交 `d01eb30` 的首轮主干 CI 在既有组合主题测试页初始化阶段超时；维护者在网页发起的[第二次运行](https://github.com/H9elix/c-insight/actions/runs/48300972772/attempts/2)全部通过，未更改产品或断言，随后才推送指向该确切提交的 `v0.25.1` 注释标签。首次失败和操作连接的 Actions 重试权限边界见 CI-REG-045／046。

[Release 工作流](https://github.com/H9elix/c-insight/actions/runs/48304291302)成功生成 7 个平台专用包、Universal 和统一的 [SHA256SUMS](https://github.com/H9elix/c-insight/releases/download/v0.25.1/SHA256SUMS)，正文只包含双语功能更新，保留 0.25／0.24／0.23 功能概述。全部正式附件下载后核对版本、发布者、目标、CRC、原生资源／权限、WASM、摘要和本地正式构建载荷；Linux 包内的搜索程序实际执行通过。

[Marketplace 发布](https://github.com/H9elix/c-insight/actions/runs/48304556763)通过可信身份自动上传，无需手动重试。8 个明确版本下载端点全部返回 `0.25.1`，解码 HTTP 压缩后的 VSIX 与 GitHub 正式附件逐字节一致。其他系统的实际安装，以及 WSL／SSH 配置和原 GBK 工程性能，继续按平台与 CI-REG-061 清单检查。

## 10. 0.25.2 筛选交互与持久标签发布记录

`2026-12-09`，维护者验收临时构建后，首项选中、搜索框 Enter 打开和工程文件持久标签合回 main。发布提交 `1031316` 的[主干 CI](https://github.com/H9elix/c-insight/actions/runs/48330758794)全部通过后，才推送指向该提交的 `v0.25.2` 注释标签。[Release](https://github.com/H9elix/c-insight/actions/runs/48332251638)和[Marketplace 自动发布](https://github.com/H9elix/c-insight/actions/runs/48332640165)均成功。

`2026-12-11` 完成发布收尾核验：GitHub 正文与版本化双语说明一致，保留原有 0.25／0.24／0.23 功能概述；7 个平台包、Universal 和统一 `SHA256SUMS` 的大小、公开摘要、CRC、版本、发布者、目标、原生资源／权限及 WASM 均通过检查，包内载荷与本地正式构建一致。Linux x64 包内 `rg --version` 实际执行通过。8 个明确版本的商城包均可下载，解码 HTTP 压缩后与 GitHub 附件逐字节一致。

交互验证与持续人工清单见 [CI-REG-024](../validation/historical-issues.zh-CN.md#ci-reg-024)、[CI-REG-042](../validation/historical-issues.zh-CN.md#ci-reg-042)和[工程文件验证](../validation/project-files.zh-CN.md)。真实中文输入法、硬件侧键及其他平台／Remote 环境按相应清单持续回归。

## 11. 0.25.3 候选列表与索引进度发布记录

`2026-12-15`，发布提交 `10cc1fa` 的[主干 CI](https://github.com/H9elix/c-insight/actions/runs/49531177808)首轮通过后，推送指向该提交的注释标签 `v0.25.3`。[Release](https://github.com/H9elix/c-insight/actions/runs/49532335187) 和 [Marketplace 自动发布](https://github.com/H9elix/c-insight/actions/runs/49532612644)均成功。依赖审计与 npm 10 安装兼容性见 [CI-REG-046](../validation/historical-issues.zh-CN.md#ci-reg-046)。

[GitHub 发布正文](https://github.com/H9elix/c-insight/releases/tag/v0.25.3)与[双语说明](../releases/v0.25.3.md)一致。7 个平台包、Universal 和统一 `SHA256SUMS` 的公开摘要、文件大小及包内校验均通过，逐项核对版本、发布者、平台、原生程序与权限、WASM 及本地正式构建载荷。Linux x64 包中提取的搜索程序可运行。商城 8 个明确版本端点的下载内容解码 HTTP 压缩后均与 GitHub 附件逐字节一致。

VS Code 1.95.0 和 1.130.0 的隔离宿主验证了[同名候选切换](../validation/code-preview-header.zh-CN.md#候选切换示例)与[内置索引进度](../validation/builtin-index.zh-CN.md#12-索引进度与耗时)。1.130.0 另通过 clangd 组合视图和 Microsoft C/C++ 宿主回归。其他平台的安装和运行、真实远程工程的悬停显示与计时仍需对应环境检查。

## 12. 0.25.4 入门引导与状态栏操作发布记录

`2026-12-17`，发布提交 `e6f63dd` 首轮通过[主干 CI](https://github.com/H9elix/c-insight/actions/runs/49951448587)后，推送指向该提交的注释标签 `v0.25.4`。[Release](https://github.com/H9elix/c-insight/actions/runs/49952492980) 和 [Marketplace 自动发布](https://github.com/H9elix/c-insight/actions/runs/49952679510)均成功。

[GitHub 发布正文](https://github.com/H9elix/c-insight/releases/tag/v0.25.4)与[双语说明](../releases/v0.25.4.md)一致。7 个平台包、Universal 和 `SHA256SUMS` 的下载大小与公开摘要均吻合。8 个包通过版本、发布者、平台、原生程序与权限、WASM 和本地构建内容比对；Linux x64 包中的搜索程序可运行。商城的 8 个安装包与 GitHub 对应附件逐字节一致。

VS Code 1.95.0 和 1.130.0 的隔离宿主均通过入门引导和状态栏操作测试。真实 WSL／SSH 工程中的路径选择、配置作用域和中文通知可按[引导验收清单](../validation/onboarding-smoke.zh-CN.md)复测，中文提示回归见 [CI-REG-044](../validation/historical-issues.zh-CN.md#ci-reg-044)。

## 13. 0.25.5 下标字段查询与索引升级发布记录

`2026-12-17`，`16fa3c7` 两次在组合视图选择测试中失败。隔离视图焦点后，`e843325` 通过[主干 CI](https://github.com/H9elix/c-insight/actions/runs/49996389276)，注释标签 `v0.25.5` 指向该提交。[Release](https://github.com/H9elix/c-insight/actions/runs/49997732491) 和 [Marketplace 自动发布](https://github.com/H9elix/c-insight/actions/runs/49998005811)均成功。

[GitHub 发布页](https://github.com/H9elix/c-insight/releases/tag/v0.25.5)正文与[双语说明](../releases/v0.25.5.md)一致。7 个平台包、Universal 和 `SHA256SUMS` 的公开摘要均与下载文件吻合。8 个包通过平台、版本、原生程序及权限、WASM 和本地构建内容比对，Linux x64 包的 ripgrep 运行正常。商城下载的 8 个安装包与 GitHub 对应附件逐字节一致。

用 Linux x64 安装包中的索引工作线程和 WASM 对双文件示例做跨版本验证。`0.25.4` 生成的旧索引中，编号和回调字段都查不到使用点，形参混入两处字段。`0.25.5` 首次升级重建两个文件并发出一次升级信号，再次启动复用两个文件且不再提醒。两轮查询中编号字段、回调字段和同名形参分别有 3、2、1 处使用，不计声明。真实工程复测见[升级和字段清单](../validation/builtin-index.zh-CN.md#13-下标后的字段与旧索引升级)。
