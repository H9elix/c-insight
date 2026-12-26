import { InsightLogger } from "../../src/diagnostics/logger";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import * as changes from "../../src/builtin/changeJournal";
import * as model from "../../src/builtin/model";
import * as cache from "../../src/builtin/cachePolicy";
import * as resources from "../../src/builtin/resourceLimits";
import * as reliability from "../../src/diagnostics/analysisReliability";
import * as progress from "../../src/builtin/indexProgress";

const compiled = ts.transpileModule(readFileSync("src/builtin/builtinService.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function deferred() { let resolve!: () => void; return { promise: new Promise<void>(r => { resolve = r; }), release: () => resolve() }; }
function fixture() {
  class Emitter {
    private callbacks = new Set<(...args: any[]) => void>();
    event = (fn: (...args: any[]) => void) => { this.callbacks.add(fn); return { dispose: () => this.callbacks.delete(fn) }; };
    fire(value?: unknown) { this.callbacks.forEach(fn => fn(value)); }
    dispose() { this.callbacks.clear(); }
  }
  const noop = () => ({ dispose() {} });
  const watcher = { dispose() {}, onDidCreate: noop, onDidChange: noop, onDidDelete: noop };
  const workspace = Object.fromEntries(["onDidSaveTextDocument", "onDidCreateFiles", "onDidDeleteFiles", "onDidRenameFiles", "onDidCloseTextDocument", "onDidChangeTextDocument", "onDidChangeWorkspaceFolders", "onDidChangeConfiguration"].map(key => [key, noop]));
  const module = { exports: {} as any };
  runInNewContext(compiled, { module, exports: module.exports, performance, setTimeout, clearTimeout, require: (id: string) => {
    if (id === "vscode") return { EventEmitter: Emitter, workspace: { ...workspace, getConfiguration: () => ({
      inspect: () => ({}), get: (_key: string, fallback: unknown) => fallback,
    }), getWorkspaceFolder: () => ({}), createFileSystemWatcher: () => watcher }, l10n: { t: (s: string) => s } };
    if (id === "./model") return model;
    if (id === "node:crypto") return crypto;
    if (id === "./indexConsent") return { IndexConsent: class { required = false; dispose() {} }, indexScopeId: () => "workspace" };
    if (id === "../diagnostics/analysisReliability") return reliability;
    if (id === "./snapshotCache") return {};
    if (id === "./cachePolicy") return cache;
    if (id === "./changeJournal") return changes;
    if (id === "./resourceLimits") return resources;
    if (id === "./indexProgress") return progress;
    if (["node:path", "node:worker_threads", "minimatch"].includes(id)) return {};
    throw new Error(`Unexpected maintenance dependency: ${id}`);
  } });
  const logs: string[] = [], batches: changes.SourceChangeBatch[] = [];
  const service = new module.exports.BuiltinService({}, new InsightLogger({appendLine: line => logs.push(line)}, "debug"));
  service.stats = { ...model.emptyBuiltinStats(), state: "ready", available: true };
  service.ensureInitialized = async () => {};
  let sync: (batch: changes.SourceChangeBatch) => Promise<void> = async () => {};
  service.synchronize = async (batch: changes.SourceChangeBatch) => { batches.push(batch); await sync(batch); };
  service.query = async () => "committed-result";
  return { service, batches, logs, syncWith: (fn: typeof sync) => { sync = fn; } };
}

describe("explicit source-index maintenance", () => {
  it("budgets space for two generations and rejects insufficient rebuild headroom before exhausting the worker", () => {
    assert.equal(resources.queryHeapLimitMiB(256), 2048); assert.equal(resources.builderHeapLimitMiB(256), 1024);
    assert.equal(resources.queryHeapLimitMiB(16), 256); assert.equal(resources.queryHeapLimitMiB(1024), 2048);
    assert.throws(() => resources.assertRebuildHeadroom({ total_available_size: 1, heap_size_limit: 256 * 1024 * 1024 }), /previous index was retained/);
    resources.assertRebuildHeadroom({ total_available_size: 256 * 1024 * 1024, heap_size_limit: 2048 * 1024 * 1024 });
  });
  it("estimates budget only from measured omissions, rounding up with headroom", () => {
    const { MiB, suggestedBudgetMiB } = resources;
    assert.equal(suggestedBudgetMiB(256 * MiB, 0), undefined);
    assert.equal(suggestedBudgetMiB(250 * MiB, 10 * MiB), 336);
    assert.equal(suggestedBudgetMiB(250 * MiB, 6 * MiB), 320);
    assert.equal(suggestedBudgetMiB(1024 * MiB, 1), 1296);
  });
  it("coalesces updates, queues one rebuild after the active batch and preserves later saves", async () => {
    const f = fixture(), updateGate = deferred(), rebuildGate = deferred();
    f.syncWith(async batch => { if (f.batches.length === 1) await updateGate.promise; else if (batch.rebuild) await rebuildGate.promise; });
    const update = f.service.refresh(); assert.equal(f.service.refresh(), update);
    await flush(); assert.equal(f.batches.length, 1);
    assert.equal(f.service.status.progress.operation, "check");
    const rebuild = f.service.rebuild(); assert.equal(f.service.rebuild(), rebuild); assert.equal(f.service.refresh(), rebuild);
    assert.equal(await f.service.request("workspace/symbol", {}), "committed-result");
    assert.equal(f.batches.length, 1, "The old batch must finish before another builder starts");
    updateGate.release(); await flush(); assert.equal(f.batches.length, 2); assert(f.batches[1].rebuild);
    assert.equal(f.service.status.progress.operation, "rebuild");
    f.service.journal.record({ uri: "saved.c", path: "saved.c" }); rebuildGate.release();
    await Promise.all([update, rebuild]); assert.equal(f.batches.length, 3); assert(!f.batches[2].full); assert(!f.batches[2].rebuild);
    assert.equal(f.batches[2].changes[0].uri, "saved.c");
    assert.equal(f.service.status.progress, undefined);
    assert.equal(f.service.status.timings.build.operation, "rebuild");
    assert(f.service.status.timings.incrementalMs >= 0);
    assert.match(f.logs.join("\n"), /operation=rebuild/);
    assert.match(f.logs.join("\n"), /operation=incremental/);
    assert.match(f.logs.join("\n"), /outcome=completed/);
    await f.service.refresh(); assert(!f.batches[3].rebuild, "Rebuild must not become the permanent update mode");
  });
  it("retains a failed rebuild for an explicit retry without repeatedly retrying during ordinary browsing", async () => {
    const f = fixture(); f.syncWith(async () => { throw new Error("builder failed"); });
    await assert.rejects(f.service.rebuild(), /builder failed/);
    assert.match(f.logs.join("\n"), /last committed index is retained/);
    assert.equal(f.service.status.progress, undefined);
    assert.equal(f.service.status.timings.build, undefined);
    assert(f.service.status.available); assert(f.service.status.updateError);
    assert.equal(await f.service.request("workspace/symbol", {}), "committed-result"); assert.equal(f.batches.length, 1);
    f.syncWith(async () => {}); await f.service.refresh(); assert(f.batches[1].rebuild);
  });
  it("rejects maintenance on a scope change and never carries its rebuild flag into the new scope", async () => {
    const f = fixture(), gate = deferred(); f.syncWith(async () => { if (f.batches.length === 1) await gate.promise; });
    const rebuild = f.service.rebuild(); await flush();
    const rejected = assert.rejects(rebuild, /workspace or index configuration changed/);
    f.service.invalidate(true); await rejected;
    gate.release(); await flush(); await f.service.whenIdle();
    assert.equal(f.batches.length, 2); assert(!f.batches[1].rebuild);
  });
  it("commits a multi-file action once and keeps distinct reasons for one URI", async () => {
    const f = fixture(), service = f.service, state = new Map<string, unknown>();
    const writes: string[] = [], calls: string[] = [];
    service.context.workspaceState = {
      get: (key: string, fallback: unknown) => state.get(key) ?? fallback,
      update: (key: string, value: unknown) => { state.set(key, value); writes.push(key); },
    };
    service.worker = {};
    service.send = async (op: string) => { calls.push(op); };
    const a = "file:///a/x.c", b = "file:///b/x.c";
    const rules = [{ uri: a, reason: "size" }, { uri: a, reason: "read" }, { uri: b, reason: "encoding" }];
    await service.setIgnoredRules([...rules, rules[0], { uri: b, reason: "binary" }], true);
    assert.equal(service.ignored.length, 3);
    await service.setIgnoredRules([rules[0], rules[2]], false);
    assert.equal(service.ignored.length, 1);
    assert.equal(service.ignored[0].reason, "read");
    assert.deepEqual(calls, ["setIgnored", "setIgnored"]);
    assert.equal(f.batches.length, 0);
    await service.setFileLimits(new Map([[a, 3 * resources.MiB], [b, 17 * resources.MiB]]));
    assert.equal(service.fileLimits.get(b), 17 * resources.MiB);
    assert.equal(service.fileLimits.get(a), 3 * resources.MiB);
    assert.equal(f.batches.length, 1);
    await service.setFileLimits(new Map([[a, undefined], [b, undefined]]));
    assert.equal(service.fileLimits.size, 0);
    assert.equal(f.batches.length, 2);
    assert.deepEqual(writes, ["builtinIgnored.workspace", "builtinIgnored.workspace", "builtinLimits.workspace", "builtinLimits.workspace"]);
    service.blocked = false;
    await service.retryFiles([a, b, a].map(uri => ({ toString: () => uri, fsPath: uri })));
    assert.equal(f.batches.length, 3);
    assert.equal(f.batches[2].changes.length, 2);
    assert.equal(f.batches[2].full, false);
  });
  it("can revoke a size exception after worker failure without starting another scan", async () => {
    const f = fixture(), uri = "file:///large.c";
    const state = new Map<string, unknown>([["builtinLimits.workspace", [[uri, 32 * resources.MiB]]]]);
    f.service.context.workspaceState = {
      get: (key: string, fallback: unknown) => state.get(key) ?? fallback,
      update: (key: string, value: unknown) => state.set(key, value),
    };
    f.service.failure = new Error("worker unavailable");
    assert.equal(f.service.fileLimits.size, 1);
    await f.service.setFileLimit(uri);
    assert.equal(f.service.fileLimits.size, 0);
    assert.equal(f.batches.length, 0);
  });
  it("reports a query-worker failure rather than mislabelling it as a scope change", async () => {
    const f = fixture(); f.syncWith(async () => {
      if (!f.service.failure) { f.service.failure = new Error("worker unavailable"); f.service.journal.invalidate(); }
      throw f.service.failure;
    });
    await assert.rejects(f.service.rebuild(), /worker unavailable/);
    assert.doesNotMatch(f.logs.join("\n"), /last committed index is retained/);
    assert.equal(f.service.status.available, false);
    assert.equal(f.batches.length, 1, "A terminated worker cannot accept a retry");
  });
  it("does not promise a retained index when the previous configuration is invalid", async () => {
    const f = fixture();
    f.service.invalidate(true);
    f.syncWith(async () => { throw new Error("index failed"); });
    await assert.rejects(f.service.whenIdle(), /index failed/);
    assert.match(f.logs.join("\n"), /no queryable index is available/);
    assert.equal(f.service.status.available, false);
    f.syncWith(async () => { f.service.blocked = false; f.service.stats.state = "ready"; });
    await f.service.refresh();
    assert(f.service.status.available);
  });
});
