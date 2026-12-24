import assert from "node:assert/strict";
import { it } from "node:test";
import { snapshot, compareDatabase } from "../../src/diagnostics/databaseDiff";

const a = {directory: "/private", file: "a.c", arguments: ["cc", "-DMODE=1", "-Iinc", "-c", "a.c"]};
const b = {...a, arguments: ["cc", "-DMODE=2", "-Iinc", "-c", "a.c"]};
const sample = (rows: unknown[]) => snapshot(Buffer.from(JSON.stringify(rows)), 10);

it("separates metadata, JSON formatting, duplicate commands, entry and flag order", () => {
  const prior = sample([a, b]);
  assert.match(compareDatabase(prior, {...prior, mtimeMs: 20}), /mtimeChanged=true .*contentChanged=false entriesChanged=false/);
  const formatted = snapshot(Buffer.from(JSON.stringify([{file:a.file, directory:a.directory, arguments:a.arguments}, b], null, 2)), 20);
  assert.match(compareDatabase(prior, formatted), /contentChanged=true entriesChanged=false/);
  assert.match(compareDatabase(prior, sample([b, a])), /modified=0 categories=entry-order/);
  assert.match(compareDatabase(prior, sample([b, b])), /modified=1 categories=defines/);
  assert.match(compareDatabase(prior, sample([{...a, arguments:["cc","-Iinc","-DMODE=1","-c","a.c"]}, b])), /entriesChanged=true/);
  assert.match(compareDatabase(prior, sample([a, {...a,file:"b.c"}])), /added=1 removed=1 modified=0/);
});

it("never reports raw command text and rejects invalid data", () => {
  const row = {directory:"/private",file:"test.c",command:"cc -DSECRET=42 -I/private/include -c test.c"};
  const result = compareDatabase(sample([row]), sample([{...row,command:"clang -DOTHER -Inew -c test.c"}]));
  assert.match(result, /categories=compiler,defines,includes/);
  assert.doesNotMatch(result, /private|SECRET|clang|test.c/);
  assert.throws(() => sample([{}]), SyntaxError);
  assert.throws(() => snapshot(Buffer.from("["), 0), SyntaxError);
});
