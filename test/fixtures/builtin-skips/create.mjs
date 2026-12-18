import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import iconv from "iconv-lite";

const batch = process.argv.length === 4 && process.argv[3] === "--batch";
if ((!batch && process.argv.length !== 3) || process.argv[2].startsWith("--")) {
  throw new Error("Usage: node test/fixtures/builtin-skips/create.mjs NEW_DIRECTORY [--batch]");
}
const root = resolve(process.argv[2]);
// Never reset a previous lab: its settings, file exceptions and ignored warnings are test state.
await mkdir(root);
const put = (name, contents) => writeFile(join(root, name), contents, { flag: "wx" });
for (const dir of [".vscode", "limits", "budget"]) await mkdir(join(root, dir));
await put(".vscode/settings.json", JSON.stringify({
  "cInsight.engine": "builtin",
  "cInsight.builtin.maximumFileSize": 2,
  "cInsight.builtin.maximumIndexSize": 16,
  "cInsight.builtin.exclude": [],
  "cInsight.session.restore": false,
  "files.encoding": "utf8",
  "files.autoGuessEncoding": false,
}, null, 2) + "\n");

await put("main.c", `#include "feature.h"

int lab_regular(void);
int lab_large(void);
int lab_beyond_16(void);

int main(void) {
    return lab_regular() + lab_large() + lab_beyond_16() + LAB_GBK_FLAG;
}
`);
await put("regular.c", "int lab_regular(void) { return 1; }\n");
await put("feature.h", iconv.encode("/* 中文：测试编码 */\n#define LAB_GBK_FLAG 4\n", "gbk"));
if (batch) {
  for (const group of ["alpha", "beta"]) {
    await mkdir(join(root, group));
    await put(group + "/same.h", iconv.encode("/* 中文：同名文件 */\n#define LAB_" + group + " 1\n", "gbk"));
  }
  for (let i = 1; i <= 99; i++) {
    await put(`alpha/part${i}.h`, iconv.encode(`/* 中文：分页测试 */\n#define LAB_PART_${i} ${i}\n`, "gbk"));
  }
}
// Deliberately not UTF-16 despite the embedded NUL.
await put("data.h", Buffer.from([0x41, 0x42, 0x00, 0x00, 0xff, 0x13, 0x61]));

// Large sources, tiny models: a long comment doesn't populate the symbol table.
for (const [name, symbol, mib] of [["large", "lab_large", 2], ["beyond-16", "lab_beyond_16", 16]]) {
  const padding = ("x".repeat(127) + "\n").repeat(mib * 8192);
  await put(`limits/${name}.c`, `int ${symbol}(void) { return ${mib}; }\n/*\n${padding}*/\n`);
}

// Small sources, large models: long unique names exercise the total budget independently.
for (let n = 0; n < 10; n++) {
  const declarations = Array.from({ length: 1000 }, (_, i) => `int budget_${n}_${i}_${"x".repeat(950)};`);
  await put(`budget/part${n}.c`, declarations.join("\n") + "\n");
}

// Keep the instructions readable after switching the project's default encoding to GBK.
await put("README.md", "\uFEFF" + await readFile(new URL("./README.md", import.meta.url), "utf8"));
console.log(`Open the new folder in VS Code: ${root}`);
