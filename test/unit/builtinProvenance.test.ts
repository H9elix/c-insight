import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { BuiltinParser } from "../../src/builtin/parser";
import { BuiltinIndex } from "../../src/builtin/index";
import { copySourceProof, sourceProof, tagSourceResult } from "../../src/builtin/sourceProvenance";
import * as path from "node:path";

let assets: string;
before(async () => {
  assets = await mkdtemp(path.join(tmpdir(), "c-insight-provenance-wasm-"));
  for (const [pkg, file] of [["web-tree-sitter", "web-tree-sitter.wasm"], ["tree-sitter-c", "tree-sitter-c.wasm"], ["tree-sitter-cpp", "tree-sitter-cpp.wasm"]]) {
    await copyFile(path.resolve("node_modules", pkg, file), path.join(assets, file));
  }
});
after(async () => { if (assets) await rm(assets, { recursive: true, force: true }); });

describe("source index result provenance", () => {
  it("tags copied definitions, symbols, outlines and call sites without modifying shared models", async () => {
    const parser = new BuiltinParser(); await parser.initialize(assets);
    const target = parser.parse("file:///target.c", "void target(void) {}\n"), caller = parser.parse("file:///caller.c", "void caller(void) { target(); }\n");
    const index = new BuiltinIndex(); index.replace([target, caller]);
    const from = index.query("textDocument/prepareCallHierarchy", { textDocument: { uri: target.uri }, position: { line: 0, character: 5 } }) as any[];
    assert.equal(from[0].data.builtinSymbolId, target.symbols[0].id);
    assert.equal(from[0].data.treeSitterId, undefined);
    const incoming = tagSourceResult(index.query("callHierarchy/incomingCalls", { item: from[0] }), index.files, 7, target.uri, "callHierarchy/incomingCalls");
    assert.equal(sourceProof(incoming[0].fromRanges[0])?.uri, caller.uri);
    assert.equal(sourceProof(incoming[0].from.selectionRange)?.hash, caller.hash);
    assert.equal(incoming[0].from.data.cInsightSource.uri, caller.uri);
    const root = (index.query("textDocument/prepareCallHierarchy", { textDocument: { uri: caller.uri }, position: { line: 0, character: 5 } }) as any[])[0];
    const outgoing = tagSourceResult(index.query("callHierarchy/outgoingCalls", { item: root }), index.files, 8, caller.uri, "callHierarchy/outgoingCalls");
    assert.equal(sourceProof(outgoing[0].fromRanges[0])?.uri, caller.uri);
    assert.equal(sourceProof(outgoing[0].to.selectionRange)?.uri, target.uri);
    assert.equal(outgoing[0].to.data.cInsightSource.generation, 8);
    const symbols = tagSourceResult(index.query("workspace/symbol", { query: "target" }), index.files, 9);
    assert.equal(sourceProof(symbols[0].location.range)?.hash, target.hash);
    const outline = tagSourceResult(index.query("textDocument/documentSymbol", { textDocument: { uri: caller.uri } }), index.files, 9, caller.uri);
    assert.equal(sourceProof(outline[0].selectionRange)?.uri, caller.uri);
    const converted = {}; copySourceProof(outline[0].selectionRange, converted);
    assert.equal(sourceProof(converted)?.generation, 9);
    assert.equal(sourceProof(target.symbols[0].selectionRange), undefined, "Tagging must not mutate immutable models");
  });
});
