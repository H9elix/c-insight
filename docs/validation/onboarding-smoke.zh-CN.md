# C Insight 首次使用与内置索引引导验收（WSL）

先按第 1～4 节走通一次“选引擎 → 建索引 → 查调用 → 重开工程”。再按第 5～7 节分别验证推迟、静默、切换引擎和保存范围。最后可用第 8 节的 VSIX 复测安装流程。

| 要验证的行为 | 测试工程 | VS Code 配置文件（Profile） | 操作 |
| --- | --- | --- | --- |
| 模拟第一次使用，测试不同按钮 | 新建 | 新建 | 每轮运行一次 `retest.sh` |
| 重新加载后是否记住决定 | 原工程 | 原配置文件 | 在测试窗口执行 `Developer: Reload Window` |
| 彻底关闭后是否记住决定 | 原工程 | 原配置文件 | 关闭测试窗口，按第 1.3 节重开 |
| 用户默认引擎是否跨工程生效 | 新建 | 原配置文件 | 按第 7 节打开第二个工程 |

## 1. 准备和启动

### 1.1 确认环境

在 Windows Terminal 中打开普通 WSL 终端，以下命令都在 WSL 的 Bash 中执行。`$HOME` 会展开成当前 Linux 用户主目录的绝对路径。界面操作只在新开的 WSL 测试窗口进行，按 `Ctrl+Shift+P` 打开命令面板。

```bash
ls -l "$HOME/projects/c-insight-onboarding-test/"{retest.sh,main.c,score.c,score.h}
ls -l "$HOME/projects/c_insight/"{package.json,dist/extension.js,dist/builtinIndexWorker.js}
type -a code
```

`retest.sh` 和三份模板源码是仓库外的本地测试工具。没有这些文件时，按第 10 节手动准备。使用桌面版 VS Code 的 WSL 启动器，避免集成终端里的 `remote-cli/code` 忽略配置文件或开发路径参数。

脚本加载已有构建，不负责重新编译。首次构建或修改插件源码后，在已安装项目依赖的仓库中执行：

```bash
npm --prefix "$HOME/projects/c_insight" run build
```

### 1.2 开始新一轮

```bash
"$HOME/projects/c-insight-onboarding-test/retest.sh"
```

记下终端打印的“测试工程”和“配置文件”。脚本只复制模板目录下的 `.c`、`.h` 文件，生成独立工程和同名配置文件，打开 `main.c` 并加载开发版。无需卸载日常版，也无需删除旧配置文件。新窗口的主题和扩展列表可能与日常窗口不同。

在原终端把下例的 `c-insight-test-AbCd1234` 换成这轮实际打印的目录名。脚本进程里的变量不会传回当前终端。

```bash
PROJECT="$HOME/projects/c-insight-test-AbCd1234"
PROFILE=$(basename -- "$PROJECT")
printf '测试工程：%s\n配置文件：%s\n' "$PROJECT" "$PROFILE"
ls -la "$PROJECT"
```

核对窗口左下角的 WSL 连接、配置文件名和工程名。开始时应有 `main.c`、`score.c` 和 `score.h`，没有 `.vscode/settings.json` 或 `.c-insight/`。如果没有首次选引擎提示，先查第 9 节。

### 1.3 重开同一轮开发窗口

关闭本轮开发窗口后，在保留上述变量的终端执行以下命令。换过终端时，先按第 1.2 节恢复原来的两个变量。不要再次运行脚本，否则测试的就是另一个工程。

```bash
code --new-window --extensionDevelopmentPath="$HOME/projects/c_insight" \
  --profile "$PROFILE" "$PROJECT" "$PROJECT/main.c"
```

## 2. 首次启动和入门指南

### 2.1 取消和重新进入

1. 激活 `main.c`。在没有使用记录、没有显式引擎设置的配置文件中，应出现“选择分析引擎…”。顺序是 clangd、内置索引、Microsoft C/C++。核对可执行文件和扩展的可用状态与当前 WSL 环境一致。
2. 按 `Esc` 取消。状态栏应以黄色显示 `C Insight: 未选择分析引擎`。切换文件、移动光标、执行“C Insight：刷新”，本窗口不应反复弹出选择框，也不应启动托管 clangd 或建立内置索引。
3. 单击黄色状态栏，选择“内置索引”，在保存范围这一步再按 `Esc`。两次取消都不应写入 `cInsight.engine`。
4. 执行“C Insight：打开视图…”。“工程文件”应能列出源码，“搜索与替换”应能搜索 `add_points`；依赖引擎的“调用者”应给出选择入口。

### 2.2 检查入门页

执行“C Insight：入门指南”，关闭页面，再从“C Insight：关于”进入。检查六步标题、插图及以下入口。按当前测试进度使用各按钮，不必为了检查入口提前建立索引。

| 步骤 | 点击后应看到 |
| --- | --- |
| 了解 C/C++ 工程 | “打开用户手册”显示与界面语言对应的手册 |
| 打开工程根目录 | “打开文件夹…”调出文件夹选择器，取消以保留测试工程 |
| 选择分析引擎 | “选择分析引擎…”进入引擎选择和保存范围，按第 3 节继续 |
| 检查工程配置 | 未完成配置时提供下一步操作，配置完成后打开工程诊断 |
| 追踪一次函数调用 | “打开视图…”可选择代码预览、调用者和引用 |
| 组合常用视图 | “创建组合视图”进入创建流程；可将上述三个视图组合后悬停检查展开效果 |

## 3. 选择内置索引并首次建立

1. 从入门页、黄色状态栏或“C Insight：选择分析引擎…”进入，选“内置索引”→“仅当前工作区”。有工程文件夹时，“仅当前工作区”应排在“设为用户默认”之前。
2. 按提示重新加载窗口，或执行 `Developer: Reload Window`。回到 `main.c`，在原终端查看工作区设置：

```bash
cat "$PROJECT/.vscode/settings.json"
ls -la "$PROJECT"
```

工作区应包含 `"cInsight.engine": "builtin"`。分别打开用户设置和远程设置的 JSON，确认两处都没有新增这项设置。此时不应生成 `.c-insight/`。

3. 检查黄色状态栏 `C Insight: 未建立索引`。通知应提供“建立索引”“暂不建立”“此工程不再提示”“切换分析引擎…”四个选项。本轮点“建立索引”。
4. 建立时状态栏显示 `Indexing` 和进度，三个文件可能瞬间完成。完成后“未建立索引”警告消失，悬停查看最近构建耗时，单击打开工程诊断。等待缓存写入后检查：

```bash
ls -la "$PROJECT/.c-insight/index/"
```

可写工程中应看到 `builtin-<工作区标识>.json.gz` 和 `.gitignore`。若诊断显示仅使用内存，记录存储原因，先验证查询，再检查目录权限。

## 4. 用示例工程验收查询和更新

### 4.1 对照调用位置

通过“C Insight：打开视图…”打开待测视图，保持可见并解除固定。用 `Ctrl+P` 输入表中的文件名和行号，把光标放在指定符号上。下表对应未修改的模板。

| 位置和符号 | 视图及预期结果 |
| --- | --- |
| `main.c:6` 的 `add_points` | 上下文、代码预览指向 `score.c:5` 的定义；头文件声明在 `score.h:8` |
| `score.c:5` 的 `add_points` | 调用者有 4 个调用点：`play_round` 内的 `main.c:6`、`main.c:7`，`main` 内的 `main.c:14`，`award_bonus` 内的 `score.c:12` |
| `main.c:4` 的 `play_round` | 被调用者包含两次 `add_points` 和一次 `award_bonus`；继续展开 `award_bonus` 可见 `score.c:12` 的调用 |
| `score.c:3` 的 `total_score` | 引用中能找到 `score.c:7` 的累加和 `main.c:15` 的读取 |
| `score.h:4` 的 `BONUS_POINTS` | 引用包含 `score.c:12` |
| `score.h:8` 的 `add_points` | 从声明可定位到 `score.c:5`；符号搜索输入 `add_points` 可找到该符号 |

按源码调用位置计数，同一函数中的两次调用算两处，声明、定义和分组标题不算调用点。单击调用点时，代码预览应定位到调用行；双击时，编辑器应跳到同一行。

### 4.2 重开和增量更新

1. 关闭测试窗口，按第 1.3 节重开。回到 `main.c` 再查 `add_points`。不应再次要求选引擎或批准建索引，仍应找到 4 处调用。
2. 只修改测试副本 `$PROJECT/main.c`，在 `add_points(20);` 下一行插入 `add_points(30);`，保存。
3. 等待更新完成，回到 `score.c:5` 重新查询。调用点应从 4 处变成 5 处，无需强制重建。若要复原，删除新增行、保存并重新查询。

## 5. 推迟、静默和手动恢复

以下每行从新一轮开始。按第 1.2 节启动，选择“内置索引”→“仅当前工作区”，重新加载，停在建索引通知处。

| 本轮操作 | 同一窗口内 | 重新加载并激活 `main.c` 后 |
| --- | --- | --- |
| 选择“暂不建立” | 黄色“未建立索引”，不重复询问 | 再次询问 |
| 直接关闭通知 | 同“暂不建立” | 再次询问 |
| 选择“此工程不再提示” | 黄色“未建立索引”，不重复询问 | 保留黄色状态，不再询问；再按第 1.3 节完整关闭并重开确认 |

每轮在批准前切换文件、移动光标、执行“C Insight：刷新”。文档符号应能列出 `main.c` 中的 `play_round` 和 `main`，工程文件和文本搜索仍可用。调用者、引用和符号搜索应提供建立索引的入口。用 `ls -la "$PROJECT"` 确认还没有 `.c-insight/`。

在不同轮次分别验证以下恢复路径，每次成功建立后都按第 4.1 节复查：

1. 单击黄色状态栏，检查“建立索引”“切换分析引擎…”“打开工程诊断”“入门指南”，选择“建立索引”。
2. 在已静默的工程执行“C Insight：更新内置索引”，应直接开始建立。再次重开工程，黄色“未建立索引”应消失。
3. 执行“C Insight：强制重建内置索引…”，先取消，确认仍未建索引；再次执行并确认，应开始建立。

## 6. 从建索引通知切换引擎

按第 5 节开始新一轮，选择“切换分析引擎…”。先按 `Esc`，确认工作区仍为 `builtin` 且尚未建索引。单击黄色状态栏，再次选择“切换分析引擎…”。以下两条路径分别测试。

### 6.1 clangd

在 WSL 检查可用版本，例如：

```bash
/usr/bin/clangd-20 --version
```

选择“clangd”→“仅当前工作区”。如需指定上述可执行文件，在 `$PROJECT/.vscode/settings.json` 中确认这两项，保留其他已有设置：

```json
{
  "cInsight.engine": "clangd",
  "cInsight.clangd.path": "/usr/bin/clangd-20"
}
```

重新加载，激活 `main.c`，在“输出 → C Insight”和“工程诊断”核对实际启动的引擎。应不再提示建立内置索引，也不生成内置索引文件。示例工程没有 `compile_commands.json`，此处检查引擎切换，不以跨文件调用数量验收 clangd。

### 6.2 Microsoft C/C++

检查选择框中的扩展状态与当前 WSL 扩展宿主一致。选择“Microsoft C/C++”→“仅当前工作区”并重载。若本轮没有安装微软扩展，检查是否提示缺失并可重新选择引擎；若已安装且 IntelliSense 可用，在工程诊断查看实际提供程序。两种情况都不应静默改用其他引擎。

## 7. 同一配置文件下打开第二个工程

这一轮会写入用户设置。只在专用测试配置文件中执行，先确认没有与日常环境共享这项设置。

1. 按第 1.2 节重新开始，首次选择“内置索引”→“设为用户默认”，重新加载。
2. 检查测试配置文件的用户设置中 `cInsight.engine` 为 `builtin`，工作区没有新增这项设置。在第一个工程选择“此工程不再提示”。
3. 用同一个 `PROFILE` 打开第二个工程，只复制源码：

```bash
SECOND=$(mktemp -d "$HOME/projects/c-insight-second-XXXXXXXX")
cp -- "$PROJECT/main.c" "$PROJECT/score.c" "$PROJECT/score.h" "$SECOND/"
printf '第二个工程：%s\n' "$SECOND"
code --new-window --extensionDevelopmentPath="$HOME/projects/c_insight" \
  --profile "$PROFILE" "$SECOND" "$SECOND/main.c"
```

第二个工程应沿用内置索引，不再询问选择哪种引擎，但仍询问是否为这个工程建立索引。第一个工程的静默决定不应影响第二个工程。

## 8. 可选：用临时 VSIX 复测真实安装

开发模式验证当前构建。需要检查安装包本身时，再按下面的流程操作。以下路径对应本地 Linux x64 预览包，其他构建请替换为实际文件名。

```bash
realpath -e "$HOME/projects/c_insight/.cache/release-packages/0.25.3-onboarding-preview/c-insight-0.25.3-linux-x64-onboarding-preview.vsix"
"$HOME/projects/c-insight-onboarding-test/retest.sh" --bare
```

1. 复制 `realpath` 打印的绝对路径。`--bare` 只准备新工程和新配置文件，不加载开发版，也不安装插件。
2. 在新窗口确认连接的是 WSL。按 `Ctrl+Shift+P`，执行“扩展：从 VSIX 安装…（Extensions: Install from VSIX…）”，选择刚才的文件。确认 C Insight 安装在 WSL 扩展宿主中。
3. 执行 `Developer: Reload Window`，打开 `main.c`，按第 2～5 节复测。关闭后重开时使用本轮实际的 `PROFILE` 和 `PROJECT`，不加开发路径：

```bash
code --new-window --profile "$PROFILE" "$PROJECT" "$PROJECT/main.c"
```

配置文件隔离启用状态，不保证隔离同一扩展宿主上同 ID、同版本的安装文件。需要保留日常安装时优先使用开发模式，安装包测试使用独立测试宿主。

## 9. 排查、记录和收尾

| 现象 | 先核对 |
| --- | --- |
| 没出现引擎选择框 | 确认本轮配置文件和工程都是新的，`main.c` 已激活。检查用户、远程、工作区和文件夹设置中是否显式写入 `cInsight.engine`。设置界面显示的默认值不等于显式配置。已有使用记录也会跳过首次选择 |
| 没出现建索引通知 | 在“C Insight：关于”核对已加载内置索引，检查是否忘了重新加载、已经静默、已有授权或存在可复用的有效快照 |
| 预期静默却重新弹窗 | 比较两次的工程绝对路径、配置文件和远程连接。多根工作区还要核对根目录列表及顺序 |
| 找不到入门指南 | 核对正在运行的扩展来自本轮开发目录或预览包，检查 WSL 扩展宿主的“输出 → C Insight” |

记录每轮的运行方式、按钮选择、状态栏文字、重开后是否弹窗、是否生成索引、`add_points` 调用点数量和异常步骤。跨语言验收时再用英文界面检查六步入门页和操作入口。反馈前去掉私人路径。

自动化补充：在已准备好测试宿主和 `xvfb-run` 的开发环境执行以下命令。测试宿主在进程内复用工作区存储，仍需人工核对第 5 节的真实重启。

```bash
npm --prefix "$HOME/projects/c_insight" run test:e2e:onboarding
```

完成后关闭测试窗口，可在 VS Code 的“配置文件”管理页删除本轮生成的配置文件，再按记录清理对应的测试目录。保留 `$HOME/projects/c-insight-onboarding-test` 模板和 `$HOME/projects/c_insight` 仓库。下次复测不需要先清理旧轮次。

## 10. 附录：没有本地脚本时手动创建工程

在 WSL 终端执行以下命令，然后在打印出的目录按第 10.1～10.3 节创建三个文件，保留空行以便对照行号。

```bash
mkdir -p "$HOME/projects"
PROJECT=$(mktemp -d "$HOME/projects/c-insight-test-XXXXXXXX")
PROFILE=$(basename -- "$PROJECT")
printf '测试工程：%s\n配置文件：%s\n' "$PROJECT" "$PROFILE"
```

创建完成后，使用第 1.3 节的命令启动开发版，或使用第 8 节末尾不含开发路径的命令打开空白环境并手动安装。后续每轮重新执行本节的命令，复制三份原始源码即可。

### 10.1 `main.c`

```c
#include "score.h"
#include <stdio.h>

static void play_round(void)
{
    add_points(10);
    add_points(20);
    award_bonus();
}

int main(void)
{
    play_round();
    add_points(1);
    printf("Total score: %d\n", total_score);
    return 0;
}
```

### 10.2 `score.c`

```c
#include "score.h"

int total_score = 0;

void add_points(int points)
{
    total_score += points;
}

void award_bonus(void)
{
    add_points(BONUS_POINTS);
}
```

### 10.3 `score.h`

```c
#ifndef SCORE_H
#define SCORE_H

#define BONUS_POINTS 5

extern int total_score;

void add_points(int points);
void award_bonus(void);

#endif
```
