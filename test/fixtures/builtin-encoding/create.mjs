import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import iconv from "iconv-lite";

if (process.argv.length !== 3 || process.argv[2].startsWith("-")) {
  throw new Error("Usage: node test/fixtures/builtin-encoding/create.mjs NEW_DIRECTORY");
}

// Keep the source fixture UTF-8 in Git. Generate real disk bytes in a new workspace.
const root = resolve(process.argv[2]);
await mkdir(root);
for (const dir of [".vscode", "legacy", "extra", "extra/batch"]) await mkdir(join(root, dir));
const put = (name, data) => writeFile(join(root, name), data, { flag: "wx" });
await put(".vscode/settings.json", JSON.stringify({
  "cInsight.engine": "builtin",
  "cInsight.builtin.gb18030Fallback": false,
  "cInsight.builtin.exclude": ["extra/**"],
  "cInsight.session.restore": false,
  "files.encoding": "utf8",
  "files.autoGuessEncoding": true,
  "files.candidateGuessEncodings": ["utf8", "gb2312"],
}, null, 2) + "\n");

await put("main.c", `#include "legacy/short.h"
#include "legacy/add.h"
#include "legacy/rare.h"
#include "ambiguous.h"
#include "utf8_control.h"

static int check_input(int value)
{
    return SHORT_GUARD(value);
}

static int transform(int value)
{
    if (!SHORT_GUARD(value))
        return 0;
    return LEGACY_ADD(value);
}

int main(void)
{
    int value = UTF8_VALUE + AMBIG_VALUE;
    return check_input(value) && transform(value) < RARE_LIMIT ? 0 : 1;
}
`);
await put("utf8_control.h", "/* 新文件 */\n#define UTF8_VALUE 1\n");
await put("legacy/short.h", iconv.encode("/* 中文 */\n#define SHORT_GUARD(v) ((v) > 0)\n", "gbk"));
await put("legacy/add.h", iconv.encode("/* 测试 */\n#define LEGACY_ADD(x) ((x) + 10)\n", "gbk"));
await put("legacy/rare.h", iconv.encode("/* 𠀀 */\n#define RARE_LIMIT 64\n", "gb18030"));
// GBK D7 A2 also decodes as a valid but unrelated UTF-8 character.
await put("ambiguous.h", iconv.encode("/* 注 */\n#define AMBIG_VALUE 3\n", "gbk"));

// 101 decoding failures span two pages, plus a separate binary control.
for (let i = 1; i <= 100; i++) {
  const id = String(i).padStart(3, "0");
  await put(`extra/batch/part_${id}.h`, iconv.encode(`/* 中文 */\n#define LAB_PART_${id} ${i}\n`, "gbk"));
}
await put("extra/batch/broken.h", Buffer.from([47, 47, 32, 0xff, 10]));
await put("extra/binary.h", Buffer.from([0x41, 0x42, 0, 0, 0xff, 0x13, 0x61]));
await put("README.md", "\uFEFF" + await readFile(new URL("./README.md", import.meta.url), "utf8"));
console.log(`Open this workspace in VS Code: ${root}`);
