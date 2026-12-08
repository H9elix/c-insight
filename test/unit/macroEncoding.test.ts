import assert from "node:assert/strict";
import { describe, it } from "node:test";
import iconv from "iconv-lite";
import { diskMacroUsr, macroDefinitionPosition, macroEncodingRisk, mergeMacroReferences } from "../../src/clangd/macroEncodingModel";
import { isPrivateMacroDocument, macroDocumentUriKey, registerPrivateMacroDocument } from "../../src/clangd/privateMacroDocuments";

const text = "/* 中文注释 */\n#define CHECK(p) (p)\n";
const position = { line: 1, character: 9 };

describe("clangd macro encoding identity", () => {
  it("detects actual GB-family saved text and byte offsets, including CRLF", () => {
    for (const encoding of ["gb2312", "gbk", "gb18030"]) for (const newline of ["\n", "\r\n"]) {
      const source = text.replaceAll("\n", newline);
      const bytes = iconv.encode(source, encoding);
      const risk = macroEncodingRisk(bytes, source, position)!;
      assert.equal(risk.name, "CHECK");
      assert.equal(risk.diskOffset, bytes.indexOf(Buffer.from("CHECK")));
      assert.equal(risk.utf8Offset, Buffer.byteLength(source.slice(0, source.indexOf("CHECK"))));
      assert(risk.utf8Offset > risk.diskOffset);
    }
  });
  it("does not flag UTF-8, ASCII, Chinese after the definition, usages or stale text", () => {
    assert.equal(macroEncodingRisk(Buffer.from(text), text, position), undefined);
    const after = "#define CHECK(p) (p)\n/* 中文 */\n";
    assert.equal(macroEncodingRisk(iconv.encode(after, "gbk"), after, { line: 0, character: 9 }), undefined);
    assert.equal(macroEncodingRisk(iconv.encode(text, "gbk"), text + " ", position), undefined);
    assert.equal(macroDefinitionPosition("  CHECK(0);", { line: 0, character: 4 }), undefined);
    assert.equal(macroDefinitionPosition(text, { line: 1, character: 2 }), undefined);
    assert.equal(macroEncodingRisk(iconv.encode(text, "utf16le"), text, position), undefined);
  });
  it("only rewrites a verified macro identity with the expected editor offset", () => {
    const risk = macroEncodingRisk(iconv.encode(text, "gbk"), text, position)!;
    const usr = `c:a.h@${risk.utf8Offset}@macro@CHECK`;
    assert.equal(diskMacroUsr(usr, risk), `c:a.h@${risk.diskOffset}@macro@CHECK`);
    for (const invalid of [undefined, "c:@macro@CHECK", "c:a.h@123@macro@CHECK", usr + "_OTHER"])
      assert.equal(diskMacroUsr(invalid, risk), undefined);
  });
  it("merges partial references without losing ranges or counting the declaration when excluded", () => {
    const risk = macroEncodingRisk(iconv.encode(text, "gbk"), text, position)!;
    const site = (uri: string, line: number, character: number) => ({ uri, range: { start: { line, character }, end: { line, character: character + 5 } } });
    const definition = site("file:///a.h", 1, 8), local = site("file:///a.h", 2, 1), cross = site("file:///a.c", 4, 3);
    assert.deepEqual(mergeMacroReferences([definition, local], [local, cross], "file:///a.h", risk, false), [local, cross]);
    assert.equal(mergeMacroReferences([definition, local], [local, cross], "file:///a.h", risk, true).length, 3);
  });
  it("hides active and recently closed private documents without hiding real files", () => {
    const uri = "file:///a.c-insight-macro-test.h", close = registerPrivateMacroDocument(uri);
    assert(isPrivateMacroDocument(uri)); close(); assert(isPrivateMacroDocument(uri));
    assert(!isPrivateMacroDocument("file:///a.h"));
  });
  it("matches equivalent encoded file URIs, including Windows drive colons and spaces", () => {
    assert.equal(macroDocumentUriKey("file:///C%3A/test/a%20b.h"), macroDocumentUriKey("file:///C:/test/a%20b.h"));
    const close = registerPrivateMacroDocument("file:///C%3A/test/private%20macro.h");
    assert(isPrivateMacroDocument("file:///C:/test/private%20macro.h")); close();
  });
});
