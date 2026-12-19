import assert from "node:assert/strict";
import { it } from "node:test";
import { boundedProbes } from "../../src/callHierarchy/boundedProbes";

it("limits probes to two concurrent requests and sixteen positions", async () => {
  let peak = 0, active = 0;
  const result = await boundedProbes(async () => Array.from({length: 30}, (_, i) => i), async n => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return n;
  }, () => false);
  assert.equal(peak, 2);
  assert.equal(result.additions.length, 16);
  assert(result.partial);
});

it("does not publish late provider results or start further requests after timeout", async () => {
  let resume!: () => void, requests = 0;
  const stalled = new Promise<void>(resolve => { resume = resolve; });
  const result = await boundedProbes(async () => [1,2,3,4], async n => {
    requests++;
    await stalled;
    return n;
  }, () => false, 25);
  resume();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.deepEqual(result, { partial: true, additions: [] });
});

it("drops cancelled work before starting any provider lookup", async () => {
  let cancelled = false, requests = 0;
  const result = await boundedProbes(async () => { cancelled = true; return [1]; }, async () => ++requests, () => cancelled);
  assert.equal(requests, 0);
  assert.deepEqual(result.additions, []);
});
