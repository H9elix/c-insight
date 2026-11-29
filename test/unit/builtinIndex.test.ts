import assert from "node:assert/strict";
import { before, after, describe, it } from "node:test";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { BuiltinParser } from "../../src/builtin/parser";
import { BuiltinIndex } from "../../src/builtin/index";
import { packFile, unpackFile } from "../../src/builtin/codec";
import type { IndexedFile, SourcePosition } from "../../src/builtin/model";

let parser: BuiltinParser, temporary: string;
before(async () => {
  temporary = await mkdtemp(path.join(tmpdir(), "c-insight-tree-sitter-"));
  await mkdir(temporary, { recursive: true });
  for (const [pkg, file] of [["web-tree-sitter", "web-tree-sitter.wasm"], ["tree-sitter-c", "tree-sitter-c.wasm"], ["tree-sitter-cpp", "tree-sitter-cpp.wasm"]]) {
    await copyFile(path.resolve("node_modules", pkg, file), path.join(temporary, file));
  }
  parser = new BuiltinParser(); await parser.initialize(temporary);
});
after(async () => { parser?.dispose(); if (temporary) await rm(temporary, { recursive: true, force: true }); });
const position = (text: string, word: string, occurrence = 0): SourcePosition => {
  const index = [...text.matchAll(new RegExp(`\\b${word}\\b`, "g"))][occurrence]?.index ?? -1;
  assert(index >= 0, `Missing ${word}`);
  const prefix = text.slice(0, index);
  return { line: prefix.split("\n").length - 1, character: index - prefix.lastIndexOf("\n") - 1 };
};
function fixture(files: Record<string, string>) {
  const index = new BuiltinIndex(), models: Record<string, IndexedFile> = {};
  for (const [file, text] of Object.entries(files)) models[file] = parser.parse(`file:///fixture/${file}`, text);
  index.replace(Object.values(models));
  const query = (method: string, file: string, word: string, occurrence = 0, extra = {}) => index.query(method, {
    textDocument: { uri: models[file].uri }, position: position(files[file], word, occurrence), ...extra,
  }) as any;
  return { index, models, query };
}

describe("Tree-sitter standalone source index", () => {
  it("binds a cross-file declaration to its definition and preserves each real call site", () => {
    const files = { "api.h": "int report(int value);\n", "api.c": "int report(int value) { return value; }\n", "main.c": '#include "api.h"\nint main(void) { report(1); report(2); return 0; }\n' };
    const { models, query, index } = fixture(files);
    const definitions = query("textDocument/definition", "main.c", "report");
    assert.equal(definitions.length, 1); assert.equal(definitions[0].uri, models["api.c"].uri);
    const declarations = query("textDocument/declaration", "main.c", "report");
    assert.equal(declarations.length, 1); assert.equal(declarations[0].uri, models["api.h"].uri);
    const root = query("textDocument/prepareCallHierarchy", "main.c", "report")[0];
    const incoming = index.query("callHierarchy/incomingCalls", { item: root }) as any[];
    assert.equal(incoming.length, 1); assert.equal(incoming[0].from.name, "main");
    assert.equal(incoming[0].fromRanges.length, 2); assert.notDeepEqual(incoming[0].fromRanges[0], incoming[0].fromRanges[1]);
    const main = query("textDocument/prepareCallHierarchy", "main.c", "main")[0];
    const outgoing = index.query("callHierarchy/outgoingCalls", { item: main }) as any[];
    assert.equal(outgoing[0].to.name, "report"); assert.deepEqual(outgoing[0].fromRanges, incoming[0].fromRanges);
  });

  it("does not merge independent static functions across files", () => {
    const text = "static void helper(void) {}\nvoid run(void) { helper(); }\n";
    const { query, models } = fixture({ "static-a.c": text, "static-b.c": text });
    const refs = query("textDocument/references", "static-a.c", "helper", 0, { context: { includeDeclaration: false } });
    assert.equal(refs.length, 1); assert.equal(refs[0].uri, models["static-a.c"].uri);
  });

  it("resolves nested local scopes and parameters instead of matching every spelling", () => {
    const text = "int value;\nint scope(int argument) {\n int value = argument;\n { int value = 2; value++; }\n return value + argument;\n}\n";
    const { query } = fixture({ "scope.c": text });
    assert.equal(query("textDocument/definition", "scope.c", "value", 3)[0].range.start.line, 3);
    assert.equal(query("textDocument/definition", "scope.c", "value", 4)[0].range.start.line, 2);
    assert.equal(query("textDocument/references", "scope.c", "argument", 0).length, 2);
  });

  it("binds distinct member types and a simple nested pointer access chain", () => {
    const text = "struct A { int id; };\nstruct B { int id; };\nstruct Wrapper { struct A *child; };\nvoid run(struct A a, struct B b, struct Wrapper *w) {\n a.id = 1; b.id = 2; w->child->id = 3;\n}\n";
    const { query } = fixture({ "members.c": text });
    const refs = query("textDocument/references", "members.c", "id", 0);
    assert.equal(refs.length, 2);
    assert.equal(query("textDocument/definition", "members.c", "id", 3)[0].range.start.line, 1);
    assert.equal(query("textDocument/definition", "members.c", "id", 4)[0].range.start.line, 0);
  });

  it("keeps source macro identity and includes conditional spelling references without expanding calls", () => {
    const text = "void target(void) {}\n#define FLAG 1\n#define ALIAS target\n#define WRAP(x) target()\n#if FLAG\nvoid first(void) { ALIAS(); WRAP(1); }\n#else\nvoid second(void) { ALIAS(); }\n#endif\n";
    const { query, models } = fixture({ "macros.c": text });
    assert.deepEqual(models["macros.c"].symbols.filter(symbol => symbol.kind === 14).map(symbol => symbol.name), ["FLAG", "ALIAS", "WRAP"]);
    assert.equal(query("textDocument/definition", "macros.c", "ALIAS", 1)[0].range.start.line, 2);
    assert.equal(query("textDocument/references", "macros.c", "ALIAS").length, 2);
    assert.equal(query("textDocument/references", "macros.c", "FLAG").length, 1);
    assert.match(query("textDocument/hover", "macros.c", "ALIAS").contents.value, /#define ALIAS target/);
    assert(models["macros.c"].symbols.some(symbol => symbol.name === "first"));
    assert(models["macros.c"].symbols.some(symbol => symbol.name === "second"));
  });

  it("uses UTF-16 columns for Chinese and supplementary characters", () => {
    const text = "void target(void) {}\nvoid run(void) { /*中文😀*/ target(); }\n";
    const { query } = fixture({ "unicode.c": text });
    const refs = query("textDocument/references", "unicode.c", "target");
    assert.equal(refs.length, 1); assert.deepEqual(refs[0].range.start, position(text, "target", 1));
  });

  it("resolves anonymous typedef members and does not bind macro parameters to globals", () => {
    const text = "typedef struct { int field; } Value;\nint arg;\n#define ID(arg) arg\nvoid run(Value value) { value.field = ID(1); }\n";
    const { query } = fixture({ "typedef.c": text });
    assert.equal(query("textDocument/definition", "typedef.c", "field", 1)[0].range.start.line, 0);
    assert.equal(query("textDocument/references", "typedef.c", "arg", 0).length, 0);
  });

  it("indexes C++ namespaces and class members without claiming overload resolution", () => {
    const text = "namespace N {\nclass C { public: int value; int method() { return value; } };\n}\n";
    const { query } = fixture({ "types.cpp": text });
    const outline = query("textDocument/documentSymbol", "types.cpp", "namespace");
    assert.equal(outline[0].name, "N"); assert.equal(outline[0].children[0].name, "C");
    assert(outline[0].children[0].children.some((symbol: any) => symbol.name === "method"));
    assert.equal(query("textDocument/definition", "types.cpp", "value", 1)[0].range.start.character, text.split("\n")[1].indexOf("value"));
  });

  it("updates and removes file contributions without retaining stale reference positions", () => {
    const first = "int old_name;\nvoid run(void) { old_name++; }\n";
    const { index, models } = fixture({ "change.c": first });
    index.update(parser.parse(models["change.c"].uri, first.replaceAll("old_name", "new_name")));
    assert.deepEqual(index.query("workspace/symbol", { query: "old_name" }), []);
    assert.equal((index.query("workspace/symbol", { query: "new_name" }) as any[]).length, 1);
    index.remove(models["change.c"].uri); assert.deepEqual(index.query("workspace/symbol", { query: "" }), []);
  });

  it("retains callback/address references with their actual source owner", () => {
    const text = "void callback(void) {}\nvoid (*registration)(void) = callback;\n";
    const { query, index } = fixture({ "callback.c": text });
    const root = query("textDocument/prepareCallHierarchy", "callback.c", "callback")[0];
    const incoming = index.query("callHierarchy/incomingCalls", { item: root }) as any[];
    assert.equal(incoming[0].from.name, "registration"); assert.equal(incoming[0].fromRanges[0].start.line, 1);
  });

  it("round-trips compact snapshots without changing identities or UTF-16 ranges", () => {
    const file = parser.parse("file:///fixture/codec.c", "struct A { int id; };\nvoid run(struct A a) { /*中文😀*/ a.id++; }\n");
    const restored = unpackFile(JSON.parse(JSON.stringify(packFile(file))));
    assert.deepEqual(JSON.parse(JSON.stringify(restored)), JSON.parse(JSON.stringify(file)));
    assert(Buffer.byteLength(JSON.stringify(packFile(file))) < Buffer.byteLength(JSON.stringify(file)));
    assert.throws(() => unpackFile({} as any), /Invalid/);
  });

  it("traverses deeply nested expression trees without using the JavaScript call stack", () => {
    const file = parser.parse("file:///fixture/deep.c", `int value;\nint deep(void) { return ${Array(10000).fill("value").join(" + ")}; }\n`);
    assert.equal(file.errors, 0); assert.equal(file.occurrences.filter(occurrence => occurrence.name === "value").length, 10000);
  });
});
