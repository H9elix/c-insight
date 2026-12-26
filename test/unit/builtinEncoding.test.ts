import assert from "node:assert/strict";
import { describe, it } from "node:test";
import iconv from "iconv-lite";
import { decodeSource, encodingFingerprint, SourceDecodingError } from "../../src/builtin/sourceEncoding";

const text = "/* 中文注释：检查参数并返回错误，保留原始编码。 */\r\n#define CI_GUARD(v) (v)\r\nint run(void) { return CI_GUARD(1); }\r\n";
const policy = (encoding: string, autoGuessEncoding = false, candidateGuessEncodings: string[] = []) => ({ encoding, autoGuessEncoding, candidateGuessEncodings });
describe("Built-in Index source encoding", () => {
  it("only offers GB18030 for failed automatic UTF-8 reads without a signature", () => {
    const legacy = iconv.encode("中文", "gbk");
    const eligible = (expected: boolean) => (err: unknown) => err instanceof SourceDecodingError && err.canTryGB18030 === expected;
    assert.throws(() => decodeSource(legacy, policy("utf8")), eligible(true));
    assert.throws(() => decodeSource(legacy, { ...policy("utf8"), override: "utf8" }), eligible(false));
    assert.throws(() => decodeSource(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), legacy])), eligible(false));
    assert.throws(() => decodeSource(Buffer.from([0x81]), policy("gbk")), eligible(false));
    assert.throws(() => decodeSource(Buffer.from([0x81]), { ...policy("utf8"), gb18030Fallback: true }), eligible(false));
  });
  it("CI-REG-064: recovers sparse GBK beyond the sample without a permissive single-byte guess", () => {
    const guessing = policy("utf8", true, ["utf8", "gb2312"]);
    const mixed = { ...guessing, gb18030Fallback: true };
    for (const comment of ["中", "中文", "中文测试输入文件解码", "a".repeat(65536) + "中文", "𠀀"]) {
      const source = "/* " + comment + " */\n#define MY_GUARD(v) (v)\n";
      const bytes = iconv.encode(source, "gb18030");
      if (comment === "中文") assert.throws(() => decodeSource(bytes, guessing), SourceDecodingError);
      for (const options of [mixed, { ...mixed, autoGuessEncoding: false }, { ...mixed, candidateGuessEncodings: [] }]) {
        const decoded = decodeSource(bytes, options);
        assert.equal(decoded.text, source);
        assert.equal(decoded.origin, "gb18030");
      }
      assert.equal(decodeSource(Buffer.from(source), mixed).encoding, "utf8");
    }
    for (const bad of [[0xff], [0x81], [0x80], [0x41, 0, 0, 0x42], [0xef, 0xbb, 0xbf, 0xd6, 0xd0]]) {
      assert.throws(() => decodeSource(Buffer.from(bad), mixed), SourceDecodingError);
    }
    assert.equal(decodeSource(iconv.encode(text, "utf16be", { addBOM: true }), mixed).origin, "bom");
    assert.notEqual(encodingFingerprint(mixed), encodingFingerprint(guessing));
  });
  it("CI-REG-064: explicit codecs resolve ambiguous bytes, reject conflicts and never fall back", () => {
    const mixed = { ...policy("utf8", true), gb18030Fallback: true };
    const forced = { ...mixed, override: "gbk" };
    const bytes = iconv.encode("/* 注 */", "gbk");
    assert.equal(decodeSource(bytes, mixed).text, "/* ע */");
    assert.equal(decodeSource(bytes, forced).text, "/* 注 */");
    assert.equal(decodeSource(bytes, forced).origin, "manual");
    assert.notEqual(encodingFingerprint(mixed), encodingFingerprint(forced));
    assert.throws(() => decodeSource(iconv.encode(text, "utf8", { addBOM: true }), forced), /BOM/);
    assert.throws(() => decodeSource(iconv.encode("𠀀", "gb18030"), forced), SourceDecodingError);
    assert.throws(() => decodeSource(iconv.encode("中文", "gbk"), { ...mixed, override: "utf8" }), SourceDecodingError);
    assert.throws(() => decodeSource(Buffer.from([1, 0, 0, 3]), forced), SourceDecodingError);
  });
  it("decodes configured UTF-8, GBK, GB2312 and GB18030 without changing source or line endings", () => {
    for (const encoding of ["utf8", "gbk", "gb2312", "gb18030"]) {
      const bytes = iconv.encode(text, encoding), original = Buffer.from(bytes);
      const result = decodeSource(bytes, policy(encoding));
      assert.equal(result.text, text); assert.equal(result.origin, "configured"); assert(bytes.equals(original));
    }
    assert.equal(decodeSource(Buffer.from("int ascii;\n")).text, "int ascii;\n");
    assert.equal(decodeSource(iconv.encode(text + "/* 𠀀 */", "gb18030"), policy("gb18030")).text, text + "/* 𠀀 */");
    assert.equal(decodeSource(Buffer.from("// literal �\n")).text, "// literal �\n");
  });
  it("honors BOM before settings and detects BOM-less UTF-16 before binary rejection", () => {
    for (const encoding of ["utf8", "utf16le", "utf16be"]) {
      const withBOM = iconv.encode(text, encoding, { addBOM: true });
      const result = decodeSource(withBOM, policy("gbk", true, ["gbk"]));
      assert.equal(result.text, text); assert.equal(result.origin, "bom");
    }
    for (const encoding of ["utf16le", "utf16be"]) {
      const result = decodeSource(iconv.encode("int value;\n", encoding));
      assert.equal(result.encoding, encoding); assert.equal(result.text, "int value;\n"); assert.equal(result.origin, "utf16");
      assert.equal(decodeSource(iconv.encode(text, encoding), policy(encoding)).text, text);
    }
  });
  it("detects mixed encodings, restricts candidates, and falls back to the configured encoding", () => {
    for (const encoding of ["gbk", "gb18030", "utf8"]) {
      const result = decodeSource(iconv.encode(text, encoding), policy("utf8", true, ["utf8", "gb18030"]));
      assert.equal(result.text, text); assert.equal(result.origin, "guess"); assert.equal(result.fallback, false);
    }
    const fallback = decodeSource(Buffer.from("int ascii;\n"), policy("utf8", true, ["gbk"]));
    assert.equal(fallback.text, "int ascii;\n"); assert.equal(fallback.fallback, true);
    assert.throws(() => decodeSource(iconv.encode(text, "gbk"), policy("utf8", true, ["utf8"])), SourceDecodingError);
    assert.equal(decodeSource(iconv.encode(text, "gbk"), policy("gbk", true, ["utf8"])).text, text);
    assert.equal(decodeSource(iconv.encode(text, "gbk"), policy("utf8", true, ["not-a-codec"])).text, text);
    const fourByte = text + "/* 𠀀 */";
    assert.equal(decodeSource(iconv.encode(fourByte, "gb18030"), policy("utf8", true)).text, fourByte);
  });
  it("rejects malformed encodings and binary input but accepts literal replacement characters", () => {
    for (const bytes of [Buffer.from([0xc3]), Buffer.from([0xff, 0xfe, 0x80]), Buffer.from([0xe4, 0xb8])]) assert.throws(() => decodeSource(bytes), error => error instanceof SourceDecodingError && error.reason === "encoding");
    assert.throws(() => decodeSource(Buffer.from([0x81]), policy("gbk")), SourceDecodingError);
    assert.throws(() => decodeSource(Buffer.from([0, 0, 1, 2])), error => error instanceof SourceDecodingError && error.reason === "binary");
    assert.throws(() => decodeSource(Buffer.from("int a;\n"), policy("nonexistent")), SourceDecodingError);
  });
  it("falls back to configured encoding when later bytes invalidate a plausible sample", () => {
    const bytes = Buffer.concat([Buffer.from("// é\r\n".repeat(12000)), iconv.encode("// 中文\r\n", "gbk")]);
    const result = decodeSource(bytes, policy("gbk", true, ["utf8"]));
    assert.equal(result.origin, "configured"); assert.equal(result.fallback, true);
    assert.equal(result.text, iconv.decode(bytes, "gbk"));
  });
  it("canonicalizes policy fingerprints and changes them when decoding behavior changes", () => {
    assert.equal(encodingFingerprint(policy("UTF-8", true, ["GBK", "utf8", "gbk"])), encodingFingerprint(policy("utf8", true, ["utf8", "gbk"])));
    assert.notEqual(encodingFingerprint(), encodingFingerprint(policy("gbk")));
    assert.notEqual(encodingFingerprint(), encodingFingerprint(policy("utf8", true)));
    assert.notEqual(encodingFingerprint(policy("utf8", true)), encodingFingerprint(policy("utf8", true, ["gbk"])));
  });
});
