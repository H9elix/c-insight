import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SourceChangeJournal } from "../../src/builtin/changeJournal";
import { SnapshotScheduler } from "../../src/builtin/snapshotScheduler";

describe("incremental source changes and background snapshot scheduling", () => {
  const change = (uri: string, deleted = false) => ({ uri, path: uri, deleted });
  it("coalesces per-file notifications without losing events received during synchronization", () => {
    const journal = new SourceChangeJournal(); assert(journal.take().full); assert(!journal.pending);
    journal.record(change("a")); journal.record(change("a", true));
    const first = journal.take(); assert.deepEqual(first.changes, [change("a", true)]);
    journal.record(change("a")); journal.record(change("b")); journal.retry(first);
    assert.deepEqual(journal.take().changes, [change("a"), change("b")]); assert(!journal.pending);
  });
  it("forces full reconciliation after configuration/root changes and never replays an old epoch", () => {
    const journal = new SourceChangeJournal(); const old = journal.take();
    journal.record(change("old")); journal.invalidate(); journal.retry(old);
    const latest = journal.take(); assert(latest.full); assert.deepEqual(latest.changes, []);
    assert.notEqual(old.epoch, latest.epoch);
  });
  it("bounds pending notifications by falling back to one full reconciliation", () => {
    const journal = new SourceChangeJournal(); journal.take();
    for (let i = 0; i < 11000; i++) journal.record(change(String(i)));
    const batch = journal.take(); assert(batch.full); assert.deepEqual(batch.changes, []);
  });
  it("queues a one-shot rebuild without cancelling an active batch or losing later notifications", () => {
    const journal = new SourceChangeJournal(); const active = journal.take();
    journal.requestFull(true); journal.requestFull();
    const rebuild = journal.take(); assert(rebuild.full); assert(rebuild.rebuild); assert.equal(rebuild.epoch, active.epoch);
    journal.record(change("saved-during-rebuild"));
    const save = journal.take(); assert(!save.full); assert(!save.rebuild); assert.equal(save.changes.length, 1);
    journal.retry(rebuild); assert(journal.take().rebuild, "A failed rebuild must not silently become a normal update");
    journal.requestFull(true); journal.invalidate(); assert(!journal.take().rebuild, "A changed scope must discard the old rebuild request");
  });
  it("writes only the latest pending job and supports explicit flushing", async () => {
    const jobs: number[] = [];
    const writer = new SnapshotScheduler<number>(async job => { jobs.push(job); }, () => {}, 10000);
    try {
      writer.schedule(1); writer.schedule(2); assert.equal(writer.state, "pending");
      await writer.flush(); assert.deepEqual(jobs, [2]); assert.equal(writer.state, "idle");
    } finally { writer.dispose(); }
  });
  it("invalidates an active generation, serializes writers and commits the latest pending one", async () => {
    let release!: () => void, began!: () => void, active = 0, maximum = 0;
    const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { began = resolve; });
    const committed: number[] = [];
    const writer = new SnapshotScheduler<number>(async (job, current) => {
      maximum = Math.max(maximum, ++active);
      if (job === 1) { began(); await gate; }
      if (current()) committed.push(job);
      active--;
    }, () => {}, 10000);
    try {
      writer.schedule(1); const flushing = writer.flush(); await started;
      writer.schedule(2); release(); await flushing;
      assert.deepEqual(committed, [2]); assert.equal(maximum, 1); assert.equal(writer.state, "idle");
    } finally { writer.dispose(); }
  });
  it("cancels an obsolete target and reports write failures without breaking subsequent jobs", async () => {
    const jobs: number[] = [], errors: unknown[] = [];
    const writer = new SnapshotScheduler<number>(async job => { if (job === 2) throw new Error("write failed"); jobs.push(job); }, () => {}, 10000, error => errors.push(error));
    try {
      writer.schedule(1); writer.cancel(); await writer.flush(); assert.deepEqual(jobs, []);
      writer.schedule(2); await writer.flush(); assert.equal(errors.length, 1);
      writer.schedule(3); await writer.flush(); assert.deepEqual(jobs, [3]);
    } finally { writer.dispose(); }
  });
});
