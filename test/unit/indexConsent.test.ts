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
  const f = { roots: ["file:///first"], engine: "builtin", prompts: 0, probes: 0, valid: false,
    answer: undefined as number | undefined | Promise<number>, commands };
  const vscode = {
    EventEmitter: class { fire() {} dispose() {} },
    workspace: { get workspaceFolders() { return f.roots.map(uri => ({ uri })); },
      getConfiguration: () => ({ get: () => f.engine }) },
    l10n: { t: (s: string) => s },
    window: { showInformationMessage: async (_: string, ...options: string[]) => {
      f.prompts++;
      assert.deepEqual(options, ["Build Index", "Not Now", "Don't Ask Again for This Project", "Switch Analysis Engine…"]);
      return options[(await f.answer) ?? -1];
    } },
    commands: { executeCommand: (id: string) => commands.push(id) },
  };
  const exports: any = {};
  runInNewContext(compiled, { exports, require: (id: string) =>
    id === "vscode" ? vscode : id === "../ids" ? ids : crypto });
  const state = { get: keys.get.bind(keys), update: async (key: string, value: string) => keys.set(key, value) };
  return Object.assign(f, { open: () => new exports.IndexConsent(state,
    async () => { f.probes++; return f.valid; }, { appendLine: assert.fail }) });
}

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

it("checks a compatible snapshot once and reuses approval after cache removal", async () => {
  const f = fixture(); f.valid = true;
  const gate = f.open(); gate.suggest(); await gate.check(); await settle();
  assert.equal(f.prompts, 0); assert.equal(f.probes, 1);
  f.valid = false; assert(!f.open().required);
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
