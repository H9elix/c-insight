# C Insight 首次使用与内置索引测试（WSL）

**快速测试只做第 1 节。** 完整测试按第 1～6 节依次操作。要测安装包，从第 7 节开始。

## 1. 第一次使用：建立索引，查到 4 处调用

### 1.1 打开测试工程

在 Windows Terminal 里打开 Ubuntu（WSL），复制并执行下面的命令。后面提到的“WSL 终端”都指这个窗口。

```bash
"$HOME/projects/c-insight-onboarding-test/retest.sh"
```

VS Code 会打开一个新窗口，自动打开 `main.c`。终端会打印“测试工程”和“配置文件”，**保留这个终端**，后面重开工程时会用到。

脚本每次都创建新工程和新的 VS Code 配置文件（Profile）。终端的“预览包”一行显示本轮使用的 Linux x64 VSIX。脚本先核对 `SHA256SUMS`，首次使用时解包到仓库的 `.vscode-test/onboarding/`，再以开发模式加载包内的扩展。重新编译源码不会改变本轮测试版本，也不需要卸载日常版。没有脚本时见第 9 节。

### 1.2 选择内置索引

在新窗口里按顺序操作：

1. 确认左下角显示 WSL。如果还没弹出引擎选择框，单击 `main.c` 编辑区。
2. 在“选择分析引擎…”中，点 **内置索引**。
3. 在保存范围中，点 **仅当前工作区**。
4. 点 **重新加载窗口**。如果提示已经消失，按 `Ctrl+Shift+P`，执行 `Developer: Reload Window`。
5. 回到 `main.c`，先看底部状态栏。

**应看到：** 底部黄色状态栏显示 `C Insight: 未建立索引`，右下角询问是否为此工程建立索引。选择引擎本身不会开始扫描。

### 1.3 建立索引

在右下角点 **建立索引**。如果通知已消失，单击底部黄色的 `C Insight: 未建立索引`，再选“建立索引”。

**应看到：** “未建立索引”消失。鼠标停在 C Insight 状态栏上，可以看到最近一次构建耗时。测试工程只有三个文件，`Indexing` 进度可能一闪而过。

### 1.4 查找调用者

1. 按 `Ctrl+Shift+P`，输入 `C Insight：打开视图`，回车，选“调用者”。
2. 按 `Ctrl+P`，输入 `score.c:5`，回车。
3. 单击第 5 行的函数名 `add_points`。如果调用者树处于折叠状态，点函数名前的小箭头。

**通过标准：** 3 个函数中共有 **4 处调用**。按源码行计数，不计函数声明和定义。

| 调用位置 | 所在函数 | 这一行的代码 |
| --- | --- | --- |
| `main.c:6` | `play_round` | `add_points(10);` |
| `main.c:7` | `play_round` | `add_points(20);` |
| `main.c:14` | `main` | `add_points(1);` |
| `score.c:12` | `award_bonus` | `add_points(BONUS_POINTS);` |

## 2. 继续用刚才的工程：验证预览、重开和保存

### 2.1 单击预览，双击跳转

1. 按 `Ctrl+Shift+P`，执行“C Insight：打开视图…”，选择“代码预览”。让“代码预览”和“调用者”都保持展开，取消固定。
2. 在“调用者”里单击 `main.c:7` 的调用点。预览应显示 `add_points(20);`，编辑器仍停在 `score.c`。
3. 双击同一调用点。编辑器应跳到 `main.c` 第 7 行。

还可以用 `Ctrl+P` 打开下表的位置，单击指定符号，核对其他视图：

| 单击哪里 | 看哪个视图 | 应看到什么 |
| --- | --- | --- |
| `main.c:6` 的 `add_points` | 代码预览、上下文 | 定义在 `score.c:5`，声明在 `score.h:8` |
| `main.c:4` 的 `play_round` | 被调用者 | 两次调用 `add_points`，一次调用 `award_bonus`；展开后者可见 `score.c:12` |
| `score.c:3` 的 `total_score` | 引用 | `score.c:7` 的累加和 `main.c:15` 的读取 |
| `score.h:4` 的 `BONUS_POINTS` | 引用 | `score.c:12` 的使用位置 |
| `score.h:8` 的 `add_points` | 代码预览 | 从声明定位到 `score.c:5` 的定义 |

### 2.2 关闭后重开同一个工程

**不要再运行 `retest.sh`。** 它会另建工程，无法验证上一次的选择是否被记住。

1. 关闭刚才的 VS Code 测试窗口。
2. 在原来的 WSL 终端复制下面整段命令。出现“测试工程路径”时，粘贴本轮终端打印的“测试工程：”后面的完整路径，按回车。

```bash
if read -r -p '测试工程路径：' PROJECT && [[ -f "$PROJECT/main.c" ]]; then
  PROFILE=$(basename -- "$PROJECT")
  EXTENSION=$("$HOME/projects/c-insight-onboarding-test/retest.sh" --extension-path) &&
  code --new-window --extensionDevelopmentPath="$EXTENSION" \
    --profile "$PROFILE" "$PROJECT" "$PROJECT/main.c"
else
  echo "找不到 main.c，请核对测试工程路径。"
fi
```

**应看到：** 不再要求选择引擎或建立索引。再次单击 `score.c:5` 的 `add_points`，仍能查到 4 处调用。

### 2.3 保存一次，看调用点从 4 处变成 5 处

1. 打开测试工程的 `main.c`，在 `add_points(20);` 下一行插入 `add_points(30);`。
2. 按 `Ctrl+S` 保存，等索引更新完成。
3. 回到 `score.c:5`，再次单击 `add_points`。

**应看到：** 调用点变为 5 处，不需要手动重建。删除新增行并保存，再查一次，应恢复为 4 处。

## 3. 第二轮：取消选择、暂不建立和不再提示

这一轮用一个新工程，依次测试三个决定。**只在开始时运行一次脚本**，后面的“重新加载”都是在当前窗口按 `Ctrl+Shift+P`，执行 `Developer: Reload Window`，再打开 `main.c`。

```bash
"$HOME/projects/c-insight-onboarding-test/retest.sh"
```

### 3.1 取消选择引擎

1. 在选择引擎时按 `Esc`。底部应显示黄色的 `C Insight: 未选择分析引擎`。
2. 单击黄色状态栏，选“选择分析引擎…”→“内置索引”，在选择保存范围时再按 `Esc`。状态应保持不变，工作区不应写入 `cInsight.engine`。
3. 切换文件并执行“C Insight：刷新”。本窗口不应再次自动弹出引擎选择框，也不应启动 clangd。
4. 执行“C Insight：打开视图…”，分别打开“工程文件”和“搜索与替换”。应能看到三个源文件，搜索 `add_points` 应有结果。

### 3.2 暂时不建索引

1. 单击黄色状态栏，选“选择分析引擎…”→“内置索引”→“仅当前工作区”→“重新加载窗口”。
2. 在建索引通知中点 **暂不建立**。
3. 在 `main.c` 中移动光标，切换文件，再执行“C Insight：刷新”。黄色的“未建立索引”应保留，本窗口不再询问。
4. 回到 `main.c`。“文档符号”应列出 `main` 和 `play_round`，“调用者”应提示先建索引。
5. 重新加载窗口。建索引通知应再次出现。
6. 这次点通知的 `×`，再重新加载窗口。通知仍应出现，留着它继续下一步。

### 3.3 让这个工程不再提示，再手动建立

1. 在刚才的通知里点 **此工程不再提示**。
2. 重新加载窗口。黄色的“未建立索引”应保留，通知不再出现。
3. 关闭测试窗口，复制第 2.2 节的重开命令，粘贴**第二轮**的工程路径。仍应保留黄色状态，不再弹窗。
4. 单击黄色状态栏，确认能选择建立索引、切换分析引擎、打开工程诊断或查看入门指南。
5. 点“建立索引”，按第 1.4 节查 `add_points`，应找到 4 处调用。

如需单独测试命令入口，可另开一轮，选“暂不建立”后执行以下任一项：

- “C Insight：更新内置索引”：应直接开始建立。
- “C Insight：强制重建内置索引…”：先取消，应保持未建立；再次执行并确认，应开始建立。

## 4. 检查入门指南的六个按钮

在已建立索引的测试窗口按 `Ctrl+Shift+P`，执行“C Insight：入门指南”。逐项点击，检查完一项就返回入门页。

| 步骤 | 点哪个按钮 | 预期结果 |
| --- | --- | --- |
| 了解 C/C++ 工程 | 打开用户手册 | 显示与界面语言对应的手册 |
| 打开工程根目录 | 打开文件夹… | 弹出文件夹选择框，按 `Esc` 取消 |
| 选择分析引擎 | 选择分析引擎… | 依次列出 clangd、内置索引、Microsoft C/C++，按 `Esc` 取消 |
| 检查工程配置 | 检查工程配置 | 打开工程诊断 |
| 追踪一次函数调用 | 打开视图… | 可以选择调用者、引用或代码预览 |
| 组合常用视图 | 创建组合视图 | 进入组合视图创建流程 |

关闭入门页，执行“C Insight：关于”→“入门指南”，应能再次打开。测试英文界面时，同样检查六个按钮和插图。

## 5. 第三轮：建索引之前换引擎

1. 在 WSL 终端重新运行 `"$HOME/projects/c-insight-onboarding-test/retest.sh"`。
2. 选“内置索引”→“仅当前工作区”→“重新加载窗口”。
3. 在右下角点 **切换分析引擎…**，按 `Esc`。应仍显示“未建立索引”。
4. 单击黄色状态栏，选“切换分析引擎…”，从下表选一种引擎，再选“仅当前工作区”并重新加载窗口。
5. 打开 `main.c`，保持 C Insight 侧栏关闭。检查下表中的现象，不应再询问是否建立内置索引。要测另一种引擎，重新从本节第 1 步开始。

| 选择 | 检查结果 |
| --- | --- |
| clangd | 此工程没有编译数据库。clangd 正常启动后，单击黄色状态栏应有“选择或输入编译数据库路径…”，按 `Esc` 退出。侧栏保持关闭，不提示打开视图 |
| Microsoft C/C++ | 当前 WSL 未安装微软扩展时，红色菜单应有“打开 Microsoft C/C++ 扩展页面”，没有 clangd 路径操作。已安装且 IntelliSense 正常时可打开工程诊断检查提供程序 |

### 5.1 可选：从红色错误恢复到正常

1. 在第 5 节选择 clangd。用 VS Code 集成终端执行 `command -v clangd-20 || command -v clangd`，记下打印的路径。没有输出时，请先确认本机可用的 clangd 路径。
2. 在测试工程的工作区设置中把 `cInsight.clangd.path` 改成 `/not-found/clangd`，执行 `Developer: Reload Window`。应出现启动错误通知，状态栏变红。
3. 单击红色状态栏。找不到 clangd 的操作应在缺少编译数据库的操作之前。底部应有“切换分析引擎…”、“打开工程诊断”和“入门指南”。按 `Esc` 关闭，侧栏应保持关闭。
4. 再次单击，选“选择或输入 clangd 路径…”，粘贴第 1 步的路径后回车，在顶部选择“仅当前工作区”。启动成功后，只剩缺少编译数据库的黄色警告。
5. 在测试工程根目录的集成终端生成一份位于工程外的数据库，复制最后打印的文件路径：

```bash
DB_DIR=$(mktemp -d)
node -e 'const fs = require("node:fs"); const rows = ["main.c", "score.c"].map(file => ({ directory: process.cwd(), file, arguments: ["cc", "-c", file] })); fs.writeFileSync(process.argv[1], JSON.stringify(rows))' "$DB_DIR/compile_commands.json"
realpath "$DB_DIR/compile_commands.json"
```

6. 单击黄色状态栏，选“选择或输入编译数据库路径…”。点文件夹按钮，选第 5 步的文件，回车后选择“仅当前工作区”。核对通知中的设置文件路径和值。启动完成后，状态栏应恢复正常，单击才打开工程诊断。两项路径只应出现在测试工程的工作区设置里。

### 5.2 可选：检查中文悬停与通知（CI-REG-044）

确认测试窗口使用简体中文。每次测试一种引擎时，运行 `"$HOME/projects/c-insight-onboarding-test/retest.sh"` 新建测试工程，直接选择对应引擎，保存到当前工作区并重新加载。下列操作只在测试工程中进行。

1. **clangd 缺少编译数据库**：打开 `main.c`，等启动完成。只有缺库问题时应显示“C Insight: 1 个问题”。悬停应看到“未找到编译数据库”和“单击查看处理方式。”。单击后选择“选择或输入编译数据库路径…”，输入 `/not-found/compile_commands.json` 并回车，检查中文错误、原路径和 `ENOENT`。按 `Esc` 取消。
2. **就绪与变更通知**：在这个新工程的根目录打开集成终端，运行下面的命令。等创建通知出现后选“重启 clangd”，悬停应显示“工程分析已就绪。”。单击查看工程诊断，检查编译数据库、当前文件和索引状态。打开 `compile_commands.json`，在文件末尾加一个换行并保存。不应出现变更提示。将 `main.c` 的 `"-c"` 改为 `"-DTEST=1", "-c"` 后保存。应提示数据库已更改，按钮为“重启 clangd”、“允许自动重启…”和“稍后”。选择“稍后”不应重启。此项需使用工作区内的文件，第 5.1 节的外部数据库不在监听范围内。

```bash
node -e 'const fs = require("node:fs"); const rows = ["main.c", "score.c"].map(file => ({ directory: process.cwd(), file, arguments: ["cc", "-c", file] })); fs.writeFileSync("compile_commands.json", JSON.stringify(rows), {flag:"wx"})'
```

3. **找不到 clangd**：按第 5.1 节第 2 步设置错误路径。红色状态应显示“C Insight 不可用”，悬停说明为“未找到可用的 clangd”，启动通知保留错误路径。按第 4 步修正路径后应恢复正常。
4. **Microsoft C/C++**：在没有安装微软扩展的测试宿主中，启动通知和悬停都应说明“当前扩展宿主未安装 Microsoft C/C++。”，不显示内部错误类名。已安装时可仅在测试工程中将 `C_Cpp.intelliSenseEngine` 设为 `disabled` 后重新加载，检查禁用原因。
5. **内置索引**：在新建的测试工程中，先不要点“建立索引”。在工程根目录的集成终端执行 `mkdir .c-insight && touch .c-insight/index`，用普通文件模拟不能创建缓存目录。建立索引后，检查悬停和菜单“查看缓存位置及原因”都说明索引仅保存在内存中。索引进度显示时保留 `Indexing`，小工程可能很快完成。

## 6. 第四轮：同一用户打开另一个工程

本轮会写入用户设置，只在独立的测试配置文件里操作。若该设置与日常环境共享，跳过本轮。

1. 在 WSL 终端重新运行 `"$HOME/projects/c-insight-onboarding-test/retest.sh"`。
2. 选“内置索引”→**设为用户默认**，重新加载。收到建索引通知后，点“此工程不再提示”。
3. 按 `Ctrl+Shift+P`，执行“首选项：打开用户设置(JSON)”，确认有 `"cInsight.engine": "builtin"`，工作区设置中没有新增这一项。
4. 在 WSL 终端执行下面的命令，按提示粘贴**第四轮**的测试工程路径。命令会沿用当前配置文件，只复制三个源文件。

```bash
if read -r -p '第四轮测试工程路径：' PROJECT && [[ -f "$PROJECT/main.c" ]]; then
  PROFILE=$(basename -- "$PROJECT")
  SECOND=$(mktemp -d "$HOME/projects/c-insight-second-XXXXXXXX") &&
  cp -- "$PROJECT/main.c" "$PROJECT/score.c" "$PROJECT/score.h" "$SECOND/" &&
  printf '第二个工程：%s\n' "$SECOND" &&
  EXTENSION=$("$HOME/projects/c-insight-onboarding-test/retest.sh" --extension-path) &&
  code --new-window --extensionDevelopmentPath="$EXTENSION" \
    --profile "$PROFILE" "$SECOND" "$SECOND/main.c"
else
  echo "找不到 main.c，请核对测试工程路径。"
fi
```

**应看到：** 第二个工程直接使用内置索引，不再要求选择引擎，但会询问是否建立索引。第一个工程的“不再提示”只对第一个工程生效。

## 7. 可选：测试 VSIX 安装包

前面直接加载解包后的扩展。如果还要验证 VS Code 的安装过程，请在独立的 WSL 测试环境操作，避免替换日常使用的同版本扩展。

1. 在 WSL 终端执行以下命令。第一行打印 Linux x64 正式包的完整路径，第二行打开一个未加载开发版的新窗口。

```bash
realpath -e "$HOME/projects/c_insight/.cache/release-packages/0.25.13/c-insight-0.25.13-linux-x64.vsix"
"$HOME/projects/c-insight-onboarding-test/retest.sh" --bare
```

2. 在新窗口按 `Ctrl+Shift+P`，执行“扩展：从 VSIX 安装…（Extensions: Install from VSIX…）”，选择第一行打印的文件。
3. 在扩展列表中确认 C Insight 已安装在 WSL 端，执行 `Developer: Reload Window`。
4. 打开 `main.c`，按第 1.2～1.4 节检查引擎选择、建立索引和 4 处调用。

要重开安装版，关闭测试窗口后用下面的命令，粘贴本轮 `--bare` 打印的工程路径。第 2.2 节的命令用于隔离加载预览包。

```bash
if read -r -p '安装版测试工程路径：' PROJECT && [[ -f "$PROJECT/main.c" ]]; then
  code --new-window --profile "$(basename -- "$PROJECT")" "$PROJECT" "$PROJECT/main.c"
else
  echo "找不到 main.c，请核对测试工程路径。"
fi
```

## 8. 遇到问题时查这里

| 现象 | 怎么做 |
| --- | --- |
| 脚本找不到预览包或校验失败 | 检查终端提示的 VSIX 和同目录的 `SHA256SUMS` 是否来自同一次打包。执行 `"$HOME/projects/c-insight-onboarding-test/retest.sh" --extension-path` 可单独检查加载目录，不创建工程 |
| 想直接测试刚改过的源码 | 在已安装依赖的仓库执行 `npm --prefix "$HOME/projects/c_insight" run build`，按第 9 节加载本地构建 |
| 没出现引擎选择框 | 确认打开了本轮的 `main.c`。检查用户、远程和工作区的设置 JSON 是否已经写了 `cInsight.engine`；需要手动选择时执行“C Insight：选择分析引擎…” |
| 没出现建索引通知 | 执行“C Insight：关于”确认当前引擎。若状态栏黄色，单击它即可手动建立；若已有可用索引，直接查调用者 |
| 重开后又被询问 | 核对工程路径和配置文件名是否与上次一致，确认上次点的是“此工程不再提示” |
| 想确认“仅当前工作区”写到了哪里 | 按 `Ctrl+Shift+E`，打开工程下的 `.vscode/settings.json`。只应在这里新增 `"cInsight.engine": "builtin"`。用户和远程设置不应改变 |
| 想检查索引文件 | 查看工程下的 `.c-insight/index/`。同意建立前不应生成索引，建好后应有 `builtin-<工作区标识>.json.gz`。若没有，打开“工程诊断”检查目录是否可写 |

需要补充自动化检查时，在安装了 `xvfb-run` 的开发环境执行 `npm --prefix "$HOME/projects/c_insight" run test:e2e:onboarding`。关闭窗口后的记忆仍需按第 3.3 节手动确认。

**测试结束：** 关闭测试窗口即可。下次直接运行脚本，不必删除旧配置。若要清理，只删除本轮记录的测试目录和同名配置文件，保留 `$HOME/projects/c-insight-onboarding-test` 模板和 `$HOME/projects/c_insight` 仓库。

## 9. 附录：没有 retest.sh 时手动启动

`retest.sh` 是仓库外的本地脚本。没有脚本时，可用以下步骤代替第 1.1 节。每次需要新工程时重复这三步。使用本地构建时，第 2.2 节和第 6 节命令中的 `EXTENSION=…` 一行改为 `EXTENSION="$HOME/projects/c_insight"`。

1. 在 WSL 终端创建测试目录，保留这个终端。

```bash
mkdir -p "$HOME/projects"
PROJECT=$(mktemp -d "$HOME/projects/c-insight-test-XXXXXXXX")
PROFILE=$(basename -- "$PROJECT")
printf '测试工程：%s\n配置文件：%s\n' "$PROJECT" "$PROFILE"
```

2. 在打印出的测试目录里按下方示例创建三个文件。保留空行，方便核对行号。
3. 回到原来的 WSL 终端，执行以下命令加载已构建的开发版，然后从第 1.2 节开始。

```bash
code --new-window --extensionDevelopmentPath="$HOME/projects/c_insight" \
  --profile "$PROFILE" "$PROJECT" "$PROJECT/main.c"
```

### 9.1 `main.c`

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

### 9.2 `score.c`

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

### 9.3 `score.h`

```c
#ifndef SCORE_H
#define SCORE_H

#define BONUS_POINTS 5

extern int total_score;

void add_points(int points);
void award_bonus(void);

#endif
```
