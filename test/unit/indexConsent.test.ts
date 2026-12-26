import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import * as crypto from "node:crypto";
import * as ts from "typescript";
import * as ids from "../../src/ids";

const compiled = ts.transpileModule(readFileSync("src/builtin/indexConsent.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture() {
  const keys = new Map<string, string>(), commands: string[] = [];
  const f = { roots: ["file:///first"], engine: "builtin", prompts: 0, probes: 0, valid: false, guarded: false,
    answer: undefined as number | undefined | Promise<number>, commands };
  const vscode = {
    EventEmitter: class { fire() {} dispose() {} },
    workspace: { get workspaceFolders() { return f.roots.map(uri => ({ uri })); },
      getConfiguration: () => ({ get: () => f.engine }) },
    l10n: { t: (s: string) => s },
    window: { showInformationMessage: async (message: string, ...options: string[]) => {
      f.prompts++;
      assert.deepEqual(options, message.includes("Rebuild the Built-in Index")
        ? ["Rebuild Index", "Rebuild Later", "Switch Analysis Engine…"]
        : ["Build Index", "Not Now", "Don't Ask Again for This Project", "Switch Analysis Engine…"]);
      return options[(await f.answer) ?? -1];
    } },
    commands: { executeCommand: (id: string) => commands.push(id) },
  };
  const exports: any = {};
  runInNewContext(compiled, { exports, require: (id: string) =>
    id === "vscode" ? vscode : id === "../ids" ? ids : crypto });
  const state = { get: keys.get.bind(keys), update: async (key: string, value: string) => keys.set(key, value) };
  return Object.assign(f, { open: () => new exports.IndexConsent(state,
    async () => {
      f.probes++;
      if (f.guarded) throw Object.assign(new Error("low heap"), { name: "IndexProtection" });
      return f.valid;
    }, { warn: assert.fail, error: assert.fail }) });
}

it("waits for manual retry after snapshot protection without prompting or changing consent (CI-REG-073)", async () => {
  for (const approved of [false, true]) {
    const f = fixture();
    if (approved) f.open().allow();
    const gate = f.open();
    f.valid = f.guarded = true;
    gate.suggest();
    await gate.check(true);
    gate.suggest();
    await gate.check(true);
    await settle();
    assert(gate.needsValidation && !gate.required && !gate.needsRebuild);
    assert.equal(f.open().required, !approved);
    assert.equal(f.prompts, 0);
    assert.equal(f.probes, 1);
    f.guarded = false;
    await Promise.all([gate.retryCheck(), gate.retryCheck()]);
    assert(!gate.needsValidation && !gate.required);
    assert.equal(f.probes, 2);
    assert.equal(f.prompts, 0);
    assert.deepEqual(f.commands, []);
  }
});

it("asks to rebuild only after retry confirms a missing approved snapshot (CI-REG-073)", async () => {
  const f = fixture();
  f.open().allow();
  const gate = f.open();
  f.guarded = true;
  await gate.check(true);
  await gate.retryCheck();
  await settle();
  assert(gate.needsValidation);
  assert.equal(f.prompts, 0);
  f.guarded = false;
  await gate.retryCheck();
  await settle();
  assert(gate.required && gate.needsRebuild);
  assert.equal(f.prompts, 1);
});

it("defers until reload, mutes only the current roots, and remembers a later manual build", async () => {
  const f = fixture();
  for (const answer of [undefined, 1, 2]) {
    const gate = f.open(); f.answer = answer;
    gate.suggest(); gate.suggest(); await settle(); gate.suggest(); await settle();
    assert(gate.required);
  }
  const muted = f.open(); muted.suggest(); await settle();
  assert.equal(f.prompts, 3); assert.equal(f.probes, 3); assert.deepEqual(f.commands, []);
  muted.allow(); assert(!f.open().required);
  f.roots.push("file:///second"); muted.reset(); assert(muted.required);
  f.roots.pop(); muted.reset(); assert(!muted.required);
  f.roots = []; assert(!f.open().required);
});

it("checks a compatible snapshot once and asks again if it disappears (CI-REG-065)", async () => {
  const f = fixture(); f.valid = true;
  const gate = f.open(); gate.suggest(); await gate.check(); await settle();
  assert.equal(f.prompts, 0); assert.equal(f.probes, 1);
  const warm = f.open();
  await warm.check(true); await warm.check(true);
  assert.equal(f.probes, 2); assert(!warm.required); assert.equal(f.prompts, 0);
  f.valid = false;
  for (const answer of [1, undefined, 0]) {
    f.answer = answer;
    const next = f.open();
    await next.check(); assert(next.needsValidation);
    await Promise.all([next.check(true), next.check(true)]);
    assert(next.required && next.needsRebuild);
    next.suggest(); await settle(); next.suggest(); await settle();
  }
  assert.equal(f.prompts, 3); assert.equal(f.probes, 5);
  assert.deepEqual(f.commands, [ids.COMMANDS.BUILTIN_UPDATE_INDEX]);
});

it("ignores a rebuild answer superseded by manual indexing or a different scope", async () => {
  for (const action of ["manual", "roots", "engine", "switch", "dispose"]) {
    const f = fixture();
    f.open().allow();
    const gate = f.open();
    let answer!: (n: number) => void;
    f.answer = new Promise<number>(r => { answer = r; });
    await gate.check(true); await settle();
    assert.equal(f.prompts, 1);
    if (action === "manual") { gate.allow(); assert(!gate.required && !gate.needsValidation); }
    if (action === "roots") { f.roots = ["file:///other"]; gate.reset(); }
    if (action === "engine") f.engine = "clangd";
    if (action === "dispose") gate.dispose();
    answer(action === "switch" ? 2 : 0);
    await settle();
    assert.deepEqual(f.commands, action === "switch" ? [ids.COMMANDS.SELECT_ENGINE] : []);
  }
});

it("routes build and switch through commands, ignoring stale replies after root or engine changes", async () => {
  for (const action of ["build", "switch", "roots", "engine"]) {
    const f = fixture(), gate = f.open();
    let resolve!: (n: number) => void;
    f.answer = new Promise<number>(r => { resolve = r; });
    gate.suggest(); await settle();
    if (action === "roots") { f.roots.reverse(); f.roots.push("file:///second"); gate.reset(); }
    if (action === "engine") f.engine = "clangd";
    resolve(action === "switch" ? 3 : 0); await settle();
    assert.deepEqual(f.commands, action === "switch" ? [ids.COMMANDS.SELECT_ENGINE] :
      action === "build" ? [ids.COMMANDS.BUILTIN_UPDATE_INDEX] : []);
    assert(gate.required);
  }
});
