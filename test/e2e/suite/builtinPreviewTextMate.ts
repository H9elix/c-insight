import assert from "node:assert/strict";
import * as vscode from "vscode";
import { PreviewTextMate } from "../../../src/views/previewTextMate";
import { renderSyntaxLine } from "../../../src/views/sourceHighlight";

export async function verifyBuiltinPreviewTextMate(): Promise<void> {
  const preview = new PreviewTextMate();
  try {
    for (const language of ["c", "cpp"]) {
      const lastLine = '/* 中文😀 */ const int value = 0x10;';
      const content = ["#define COUNT 2", "/* start", ...Array<string>(130).fill("inside"),
        "end */", ...(language === "cpp" ? ['auto raw = R"tag(', 'inside raw', ')tag";'] : []), lastLine].join("\r\n");
      const document = await vscode.workspace.openTextDocument({ language, content });
      const last = document.lineCount - 1;
      const started = Date.now();
      let result = await preview.highlight(document, 128, last);
      const cold = Date.now() - started;
      for (let attempt = 0; !result && attempt < 5; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        result = await preview.highlight(document, 128, last);
      }
      assert(result, `Expected TextMate spans for ${language}`);
      assert.deepEqual(result[0], [{ start: 0, end: 6, category: "comment" }]);
      if (language === "cpp") assert.equal(result[last - 130][0].category, "string");
      const number = result.at(-1)?.find(span => span.category === "number");
      assert.equal(number?.start, lastLine.indexOf("0x10"));
      assert.equal(number?.end, lastLine.indexOf(";"));
      const warmStarted = Date.now();
      const warm = await preview.highlight(document, last, last);
      assert.deepEqual(warm?.[0], result.at(-1));
      const warmElapsed = Date.now() - warmStarted;
      const macro = await preview.highlight(document, 0, 0);
      assert(macro?.[0].some(span => span.category === "macroDefinition" && span.start <= 8 && span.end >= 13));
      const sample = ["#define LOG(...) printf(__VA_ARGS__)", "[[nodiscard]] static inline int f(int n) {",
        "  x->a = v.b + 0.5; goto done;", 'done: printf("escape \\n %04d", n); return 0;', "}"];
      const detailed = await vscode.workspace.openTextDocument({ language, content: sample.join("\n") });
      const syntax = await preview.highlight(detailed, 0, sample.length - 1);
      assert(syntax);
      const html = sample.map((line, i) => renderSyntaxLine(line, syntax[i], 0, 0)).join("\n");
      for (const category of ["macroDefinition", "variadic", "directive", "modifier", "primitive", "attribute", "escape", "format"]) {
        assert(html.includes("syn-" + category), language + ": " + category);
      }
      assert.equal(html.match(/syn-label/g)?.length, 2);
      assert.equal(html.match(/syn-memberAccess/g)?.length, 2);
      console.log(`Builtin TextMate ${language}: first request ${cold} ms, warm range ${warmElapsed} ms, process RSS ${Math.round(process.memoryUsage().rss / 1048576)} MiB`);
    }
  } finally {
    preview.dispose();
  }
}
