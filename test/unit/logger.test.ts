import assert from "node:assert/strict";
import { it } from "node:test";
import { resolve } from "node:path";
import { InsightLogger, logLevel } from "../../src/diagnostics/logger";

it("filters at the selected level before evaluation and keeps old spans silent after switching", () => {
  const lines: string[] = [];
  const log = new InsightLogger({appendLine: line => lines.push(line)});
  let calls = 0;
  log.debug("Probe", () => String(++calls));
  log.error("Probe", "not an error", {code: -32800});
  assert.equal(lines.length, 0);
  assert.equal(logLevel("constructor"), "info");
  assert.equal(logLevel(undefined), "info");
  assert.equal(calls, 0);
  for (const [i, key] of ["debug", "info", "warn", "error", "off"].entries()) {
    log.setLevel(key);
    lines.length = 0;
    log.debug("Probe", () => String(++calls));
    log.info("Probe", "ok");
    log.warn("Probe", "warn");
    log.error("Probe", "failed");
    assert.equal(lines.length, 4 - i);
    assert(lines.every(line => /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}\] \[\w+\] +\[Probe\]/.test(line)));
  }
  assert.equal(calls, 1);
  log.setLevel("debug");
  const trace = log.trace("Query", "begin")!;
  log.trace("Query", "other");
  trace("cancelled");
  log.setLevel("off");
  log.setLevel("debug");
  trace("late");
  assert.deepEqual(lines.map(line => line.match(/#\d+/)?.[0]), ["#1", "#2", "#1"]);
});

it("uses relative or stable opaque paths, omits exception text, isolates sink and formatting errors", () => {
  const lines: string[] = [];
  const log = new InsightLogger({appendLine: line => lines.push(line)}, "debug", () => [resolve("w"), resolve("b")]);
  assert.equal(log.file(resolve("b/sub/f.c")), "<root-2>/sub/f.c");
  assert.equal(log.file(resolve("w2/private")), "<external-1>");
  assert.equal(log.file(resolve("secret")), "<external-2>");
  assert.equal(log.file(resolve("w2/private")), "<external-1>");
  log.error("Engine", "start", Object.assign(new Error("private -DSECRET"), {code:"ENOENT"}));
  assert.match(lines[0], /ENOENT/);
  assert.doesNotMatch(lines[0], /private|SECRET/);
  log.debug("test", () => {throw new Error();});
  new InsightLogger({appendLine() {throw new Error();}}).warn("test", "message");
  log.dispose();
});
