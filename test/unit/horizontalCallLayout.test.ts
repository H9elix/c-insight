import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { layoutCallBranches } from "../../src/views/horizontalCallLayout";

describe("horizontal call tree geometry", () => {
  it("preserves separate occurrences, nested branches, independent roots and keyboard order", () => {
    const rows = [
      {id: "notice"}, {id: "report"}, {id: "add:12", parent: "report"},
      {id: "calculate", parent: "add:12"}, {id: "process", parent: "add:12"},
      {id: "add:25", parent: "report"}, {id: "main:36", parent: "report"},
      {id: "main:42", parent: "report"}, {id: "main:58", parent: "report"},
    ];
    const tree = layoutCallBranches(rows, [230, 75, 85, 140, 80, 70, 125, 90, 90]);
    const [notice, root, add, calculate, process, other, main] = tree.nodes;
    assert.deepEqual(root.children, [2, 5, 6, 7, 8]);
    assert.equal(add.y, (calculate.y + process.y) / 2);
    assert.equal(root.y, (calculate.y + tree.nodes[8].y) / 2);
    assert(notice.y < calculate.y && process.y < other.y && other.y < main.y);
    assert.equal(add.x, main.x);
    assert(calculate.x > main.x + main.width);
    assert(add.x > notice.x + notice.width);
    assert.deepEqual(tree.viewport(0, 0, tree.width, tree.height).indices, rows.map((_, i) => i));
    assert.deepEqual(tree.viewport(calculate.x, 0, tree.width, tree.height).indices, [3, 4]);
  });

  it("clips a long trunk even when the parent and both ends are outside the viewport", () => {
    const rows = [{id:"root"}, ...Array.from({length:5000}, (_, i) => ({id:String(i), parent:"root"}))];
    const tree = layoutCallBranches(rows, rows.map(() => 90));
    const top = tree.byId.get("4100")!.y, bottom = top + 180;
    const {indices, path} = tree.viewport(0, top, tree.width, bottom);
    assert.deepEqual(indices, [4101,4102,4103,4104,4105,4106,4107]);
    assert(path.includes(` ${top} V ${bottom}`));
    assert.equal(layoutCallBranches([], []).viewport(0, 0, 500, 500).path, "");
  });
});
