import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NavigationHistoryInput,
  NavigationHistoryStore,
  navigationOrigin,
} from "../../src/history/navigationHistoryModel";

function entry(
  line: number,
  title = `symbol${line}`,
): NavigationHistoryInput {
  return {
    visit: "manual",
    uri: "file:///workspace/main.cpp",
    range: {
      start: { line, character: 1 },
      end: { line, character: 5 },
    },
    mode: "definition",
    origin: "definition",
    title,
  };
}

describe("navigation history", () => {
  it("merges consecutive duplicate locations when enabled", () => {
    const store = new NavigationHistoryStore(20, true);
    const first = store.add(entry(1, "first"), 10);
    const merged = store.add(entry(1, "updated"), 20);
    assert.equal(store.all.length, 1);
    assert.equal(merged.id, first.id);
    assert.equal(merged.title, "updated");
    assert.equal(merged.timestamp, 20);
  });

  it("restores entries, cursor, and continues with a higher id", () => {
    const store = new NavigationHistoryStore(20, true);
    const first = store.add(entry(1), 10);
    const second = store.add(
      { ...entry(2), mode: "reference", origin: "reference" },
      20,
    );
    const restored = new NavigationHistoryStore(20, true);
    restored.restore(store.all, first.id);
    assert.equal(restored.current?.id, first.id);
    assert.equal(restored.canForward, true);
    const next = restored.add(
      { ...entry(3), mode: "caller", origin: "caller" },
      30,
    );
    assert.ok(next.id > second.id);
  });

  it("retains explicit editor duplicates when merging is disabled", () => {
    const store = new NavigationHistoryStore(20, false);
    store.add({...entry(1), visit: "editor"});
    store.add({...entry(1), visit: "editor"});
    assert.equal(store.all.length, 2);
  });

  it("returns to the clicked word, skips editor actions and preserves each visit across reload", () => {
    const store = new NavigationHistoryStore(20, true);
    const a = store.add({...entry(31), visit: "automatic"});
    const editor = store.add({...entry(9), visit: "editor"});
    assert.equal(store.current?.id, a.id);
    const b = store.add(entry(207), 12, {id: a.id, range: entry(38).range, title: "Timer"});
    assert.equal(store.all.length, 3);
    const restored = new NavigationHistoryStore(20, true);
    restored.restore(JSON.parse(JSON.stringify(store.all)), b.id);
    assert.equal(restored.select(editor.id), undefined);
    assert.equal(restored.back()?.id, a.id);
    assert.equal(restored.current?.returnPoint?.range.start.line, 38);
    assert.equal(restored.current?.range.start.line, 31);
    assert.equal(restored.canBack, false);
    restored.add({...entry(6), visit: "editor"});
    assert.equal(restored.forward()?.id, b.id);
    restored.back();
    restored.add(entry(38));
    assert.equal(restored.canForward, true, "same displayed location must not erase forward history");
    restored.add(entry(7));
    assert.equal(restored.canForward, false);
    assert.deepEqual(restored.all.map(e => e.range.start.line), [31, 9, 6, 7]);
  });

  it("replays distinct visible targets only, including a declaration followed by its definition", () => {
    const store = new NavigationHistoryStore(20, false);
    store.restore([{...entry(4), visit: undefined, id: 3, timestamp: 42}]);
    const a = store.add({...entry(1), mode: "declaration", visit: "automatic"});
    store.add(entry(1));
    store.add(entry(5));
    const last = store.add(entry(1));
    assert.equal(store.all.length, 4);
    assert.notEqual(last.id, a.id);
    assert.equal(store.back()?.range.start.line, 5);
    assert.equal(store.back()?.id, a.id);
    assert.equal(store.canBack, false);
    assert.equal(store.select(last.id)?.id, last.id);
    assert.equal(store.canForward, false);
  });

  it("enforces the maximum entry count", () => {
    const store = new NavigationHistoryStore(3, true);
    store.add(entry(1));
    store.add(entry(2));
    store.add(entry(3));
    store.add(entry(4));
    assert.deepEqual(
      store.all.map((item) => item.range.start.line),
      [2, 3, 4],
    );
  });

  it("skips unavailable entries in both directions until manually selected", () => {
    const store = new NavigationHistoryStore(20, true);
    const a = store.add(entry(1));
    const missing = store.add(entry(2));
    const b = store.add(entry(3));
    store.markUnavailable(missing);
    assert.equal(store.back()?.id, a.id);
    assert.equal(store.forward()?.id, b.id);
    store.select(missing.id);
    assert.equal(store.forward()?.id, b.id);
    assert.equal(store.back()?.id, missing.id);
  });

  it("keeps distinct scroll offsets on repeated visits and discards malformed snapshots", () => {
    const store = new NavigationHistoryStore(20, true);
    const first = store.add(entry(1));
    const scroll = {startLine: 0, endLine: 20, anchorLine: 4, anchorOffset: 3, scrollLeft: 15};
    first.scroll = scroll;
    store.add(entry(2)).scroll = {...scroll, anchorLine: 21};
    store.add(entry(1)).scroll = {...scroll, scrollLeft: 27};
    store.restore(store.all);
    assert.equal(store.current?.scroll?.scrollLeft, 27);
    assert.equal(store.back()?.scroll, undefined);
    assert.deepEqual(store.back()?.scroll, scroll);
  });

  it("supports back, forward, selection, and branch truncation", () => {
    const store = new NavigationHistoryStore(20, true);
    const first = store.add(entry(1));
    store.add(entry(2));
    const third = store.add(entry(3));
    assert.equal(store.back()?.range.start.line, 2);
    assert.equal(store.back()?.id, first.id);
    assert.equal(store.forward()?.range.start.line, 2);
    assert.equal(store.select(third.id)?.id, third.id);
    assert.equal(store.back()?.range.start.line, 2);
    store.add(entry(4));
    assert.equal(store.canForward, false);
    assert.deepEqual(
      store.all.map((item) => item.range.start.line),
      [1, 2, 4],
    );
  });

  it("maps modes and interaction sources to filter origins", () => {
    assert.equal(navigationOrigin("definition", "selection"), "definition");
    assert.equal(navigationOrigin("declaration", "selection"), "declaration");
    assert.equal(navigationOrigin("reference", "selection"), "reference");
    assert.equal(navigationOrigin("caller", "selection"), "caller");
    assert.equal(
      navigationOrigin("callee-call-site", "selection"),
      "callee",
    );
    assert.equal(
      navigationOrigin("definition", "interaction"),
      "code-preview",
    );
  });
});
