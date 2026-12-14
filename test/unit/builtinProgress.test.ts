import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BuiltinProgressTracker, FileProgressReporter, filePercentage, showIndexActivity, type FileProgress } from "../../src/builtin/indexProgress";

describe("Built-in Index progress", () => {
  it("delays only incremental activity for the first second", () => {
    for (const operation of ["build", "rebuild", "check", "incremental"] as const) {
      assert.equal(showIndexActivity({ phase: "scanning", operation, elapsedMs: 999 }), operation !== "incremental");
      assert(showIndexActivity({ phase: "scanning", operation, elapsedMs: 1000 }));
    }
  });
  it("throttles completed files, counts every outcome and switches to organizing before 100%", () => {
    let now = 0;
    const events: FileProgress[] = [];
    const reporter = new FileProgressReporter(5, event => events.push(event), () => now);
    reporter.complete("reused");
    now = 199; reporter.complete("skipped");
    assert.equal(events.length, 1);
    now = 200; reporter.complete("parsed");
    now = 400; reporter.complete("parsed");
    now = 800; reporter.complete("skipped");
    reporter.phase("organizing");
    assert.deepEqual(events.map(files => filePercentage({ files, phase: files.phase, operation: "check", elapsedMs: now })),
      [0, 60, 80, undefined]);
    assert.deepEqual(events.at(-1), { phase: "organizing", completed: 5, total: 5, parsed: 2, reused: 1, skipped: 2 });
  });

  it("does not invent a denominator for empty batches or extra budget retries", () => {
    const events: FileProgress[] = [];
    const reporter = new FileProgressReporter(0, event => events.push(event));
    reporter.phase("retrying"); reporter.phase("retrying");
    reporter.complete("parsed");
    reporter.phase("organizing");
    assert.deepEqual(events.map(event => event.phase), ["retrying", "organizing"]);
    assert.equal(events[1].completed, 1);
    assert.equal(events[1].total, undefined);
  });

  it("includes loading but excludes idle time and persistence, and separates later checks and increments", () => {
    let now = 0;
    let completedAt = "2026-01-02T10:11:12.000Z";
    const tracker = new BuiltinProgressTracker(() => {}, () => now, () => new Date(completedAt));
    try {
      const load = tracker.start("build", true);
      now = 560; tracker.finish(load, true);
      now = 5000;
      const build = tracker.start("build");
      now += 13000;
      assert.equal(tracker.snapshot.progress?.elapsedMs, 13560);
      tracker.finish(build, true);
      const first = { operation: "build", elapsedMs: 13560, completedAt };
      // Adjusting the wall clock must not affect elapsed time or an earlier build.
      completedAt = "2026-01-02T09:12:13.000Z";
      now += 10000;
      const check = tracker.start("check");
      now += 850; tracker.finish(check, true);
      const update = tracker.start("incremental");
      now += 9; tracker.finish(update, true);
      assert.deepEqual(tracker.snapshot.timings, { build: first, checkMs: 850, incrementalMs: 9 });
      const failed = tracker.start("rebuild");
      now += 500; tracker.finish(failed, false);
      assert.equal(tracker.snapshot.progress, undefined);
      assert.deepEqual(tracker.snapshot.timings.build, first);
      const rebuilt = tracker.start("rebuild");
      now += 345; tracker.finish(rebuilt, true);
      assert.deepEqual(tracker.snapshot.timings, { build: { operation: "rebuild", elapsedMs: 345, completedAt } });
    } finally { tracker.reset(); }
  });

  it("ignores stale events and clears timing history when the index scope changes", () => {
    const tracker = new BuiltinProgressTracker(() => {});
    try {
      const old = tracker.start("check");
      tracker.finish(old, true);
      tracker.reset(true);
      const next = tracker.start("build");
      tracker.report(old, { phase: "files", total: 5, completed: 2, parsed: 1, reused: 1, skipped: 0 });
      tracker.finish(old, true);
      assert.deepEqual(tracker.snapshot.timings, {});
      assert.equal(tracker.snapshot.progress?.phase, "scanning");
      tracker.finish(next, false);
      assert.equal(tracker.snapshot.progress, undefined);
    } finally { tracker.reset(); }
  });
});
