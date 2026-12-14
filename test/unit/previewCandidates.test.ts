import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LocationResult } from "../../src/models/types";
import { bareSymbolName, PreviewCandidates } from "../../src/views/previewCandidates";

function at(path: string, line = 0, character = 0, length = 4): LocationResult {
  return {uri: {toString: () => path}, range: {
    start: {line, character}, end: {line, character: character + length},
  }} as LocationResult;
}
const use = at("main.c");
const origin = {uri: use.uri, position: use.range.start, name: "init"};
const symbol = (name: string, path: string, line: number) => ({name, path, kind: 12, location: at(path, line)});

describe("Code Preview candidate groups", () => {
  it("keeps provider order and original ranges, but merges metadata at a shared start", () => {
    const a = at("a.c", 1), b = at("b.c"), shared = at("a.c", 1, 0, 20), header = at("a.h");
    const info = symbol("ns::init(int)", "a.c", 1);
    const list = new PreviewCandidates(origin, [b, a, shared], [shared, header, header], [info, symbol("init", "a.h", 0)]);
    assert.deepEqual(list.groups.definition.map(row => row.location), [b, a]);
    assert.equal(list.find(shared)?.location, a);
    assert.equal(list.find(a)?.symbol, info);
    assert.equal(list.find(a)?.index, 1);
    assert.deepEqual(list.groups.declaration.map(row => row.location), [header]);
    assert.equal(list.groups.workspace.length, 0);
    assert.equal(list.find(use), undefined);
  });

  it("keeps distinct overloads, macros and platform definitions and cycles only within the chosen group", () => {
    const a = at("a.c"), b = at("b.c"), header = at("api.h");
    const list = new PreviewCandidates(origin, [a, b], [header], [
      symbol("init_device", "a.c", 12), symbol("Init", "a.c", 13), symbol("other::init(int)", "c.cpp", 9),
      symbol("init(double)", "c.cpp", 3), {...symbol("init", "c.h", 3), kind: 14},
    ]);
    assert.deepEqual(list.groups.workspace.map(row => row.symbol?.name), ["init(double)", "other::init(int)", "init"]);
    assert.equal(list.step(list.find(a)!, -1).location, b);
    assert.equal(list.step(list.find(b)!, 1).location, a);
    assert.equal(list.step(list.find(header)!, 1).location, header);
    assert.equal(list.step(list.groups.workspace[0], -1).index, 2);
    assert(list.includesFile("main.c") && list.includesFile("c.h") && !list.includesFile("unknown"));
  });

  it("distinguishes pending requests from empty results and uses an exact identifier", () => {
    const initial = new PreviewCandidates(origin, [use]);
    assert.equal(initial.declarations, undefined);
    assert(!initial.workspaceLoaded);
    assert(new PreviewCandidates(origin, [use], [], []).workspaceLoaded);
    assert.equal(bareSymbolName("ns::init(const ns::X&)"), "init");
    assert.equal(bareSymbolName("~init"), "");
    assert.equal(bareSymbolName("初始化"), "初始化");
    assert.equal(bareSymbolName("_init_2"), "_init_2");
  });
});
