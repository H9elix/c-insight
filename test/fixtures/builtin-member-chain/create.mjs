import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith("-")) {
  throw new Error("Usage: node test/fixtures/builtin-member-chain/create.mjs NEW_DIRECTORY");
}

// Keep the reproducer outside the plugin's own index. Never overwrite an existing lab.
const root = resolve(process.argv[2]);
await mkdir(root);
const put = (name, contents) => writeFile(join(root, name), contents, { flag: "wx" });
await mkdir(join(root, ".vscode"));
await put(".vscode/settings.json", JSON.stringify({
  "cInsight.engine": "builtin",
  "cInsight.builtin.maximumIndexSize": 256,
  "cInsight.builtin.exclude": [],
  "cInsight.logLevel": "debug",
  "cInsight.session.restore": false,
  "cInsight.codePreview.semanticHighlighting": true,
  "[c]": { "editor.semanticHighlighting.enabled": true },
}, null, 2) + "\n");
await put(".gitignore", ".c-insight/\n");

// A translation unit includes one board; the syntax index sees all twenty.
await mkdir(join(root, "boards"));
for (let n = 1; n <= 20; n++) {
  const board = "board_" + String(n).padStart(2, "0");
  await put(`boards/${board}.h`, `/* ${board} */
typedef struct Row {
    struct Row *next;
    int data;
} Row;
`);
}
await put("main.c", `#include "boards/board_01.h"

static int check(Row *p)
{
    return p->next->next->next->next->next->data;
}

int main(void)
{
    Row row = {0};
    row.next = &row;
    return check(&row);
}
`);
await put("README.md", await readFile(new URL("./README.md", import.meta.url)));
console.log("Open the new folder in VS Code:", root);
