import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import * as engineModel from "../../src/analysis/analysisEngineModel";
import * as ids from "../../src/ids";

function load(file: string, dependencies: Record<string, unknown>): any {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  runInNewContext(compiled, { module, exports: module.exports, setTimeout, clearTimeout, require: (id: string) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  } });
  return module.exports;
}

describe("explicit analysis engine configuration", () => {
  it("gates only new profiles and saves only a confirmed selection in the chosen scope", async () => {
    const settings: Record<string, string> = {}, memory = new Map<string, unknown>();
    const writes: unknown[] = [], alerts: unknown[] = [], choices: number[] = [];
    const store = { get: (k: string) => memory.get(k), update: async (k: string, v: unknown) => memory.set(k, v) };
    const context = { globalState: store, workspaceState: store, subscriptions: [] };
    const vscode = {
      Uri: { joinPath: () => ({ scheme: "file", fsPath: "/test/.vscode/settings.json" }) },
      workspace: { isTrusted: false, workspaceFolders: [{ uri: "file:///test" }],
        onDidChangeConfiguration: () => ({ dispose() {} }), getConfiguration: () => ({
        inspect: () => settings, get: () => settings.workspaceValue ?? settings.globalValue ?? "clangd",
        update: async (key: string, value: string, scope: number) => {
          writes.push([key, value, scope]); settings[scope === 2 ? "workspaceValue" : "globalValue"] = value;
        },
      }) },
      ConfigurationTarget: { Global: 1, Workspace: 2 },
      window: {
        showQuickPick: async (items: any[]) => (await items)[choices.shift() ?? -1],
        showInformationMessage: async (message: string) => { alerts.push(message); },
        showWarningMessage: async (message: string) => { alerts.push(message); },
      }, l10n: { t: (s: string) => s }, commands: { registerCommand() {} },
    };
    const loaded = load("src/activation/engineSelection.ts", {
      "../configuration/guidedSetting": load("src/configuration/guidedSetting.ts", { vscode }),
      vscode, "../ids": ids, "node:fs/promises": {}, "node:path": path, "../clangd/clangdLocator": {},
      "../analysis/microsoftProviderStatus": { microsoftProviderStatus: () => ({ state: "disabled" }) },
    });
    for (const name of ["workspaceValue", "globalValue", "workspaceFolderValue"]) {
      settings[name] = "clangd"; assert.equal(loaded.needsEngineSelection(context), false); delete settings[name];
    }
    for (const name of ["viewDiscoveryNoticeShown", "cInsight.workspaceSession", "microsoftEngineSemanticProviderNoticeShown"]) {
      memory.set(name, true); assert.equal(loaded.needsEngineSelection(context), false); memory.clear();
    }
    const picker = new loaded.EngineSelection(context, {});
    assert.equal(picker.pending, true);
    choices.push(1, -1);
    await Promise.all([picker.select(), picker.select()]);
    assert.equal(writes.length, 0);
    choices.push(0, 0);
    await picker.select();
    assert.deepEqual(writes, [["engine", "clangd", 2]]);
    assert.equal(alerts.length, 1);
    choices.push(1, 1);
    await picker.select();
    assert.deepEqual(writes.at(-1), ["engine", "builtin", 1]);
    assert.match(String(alerts.at(-1)), /Overridden here/);
    delete settings.workspaceValue; delete settings.globalValue;
    assert.equal(loaded.needsEngineSelection(context), false);
  });

  it("accepts only the three supported engine values without a legacy alias or fallback", () => {
    for (const value of ["clangd", "microsoft", "builtin"] as const) assert.equal(engineModel.parseAnalysisEngine(value), value);
    for (const value of ["tree-sitter", "Builtin", "", null, undefined, false, 1, {}]) {
      assert.throws(() => engineModel.parseAnalysisEngine(value), engineModel.InvalidAnalysisEngineError);
    }
  });

  it("uses clangd only for an absent setting and offers correction without writing configuration", async () => {
    const state: { value: unknown } = { value: undefined };
    const commands: unknown[][] = [], messages: string[] = [];
    const vscode = {
      workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => state.value === undefined ? fallback : state.value }) },
      l10n: { t: (s: string, args: Record<string, string> = {}) => s.replace(/\{([^}]+)\}/g, (_m, key: string) => args[key]) },
      window: { showErrorMessage: async (message: string, action: string) => { messages.push(message); return action; } },
      commands: { executeCommand: async (...args: unknown[]) => { commands.push(args); } },
    };
    const loaded = load("src/analysis/analysisEngine.ts", { vscode, "./analysisEngineModel": engineModel, "../ids": ids });
    assert.equal(loaded.configuredAnalysisEngine(), "clangd");
    state.value = "tree-sitter";
    assert.throws(() => loaded.configuredAnalysisEngine(), engineModel.InvalidAnalysisEngineError);
    const error = new engineModel.InvalidAnalysisEngineError(state.value);
    loaded.showInvalidAnalysisEngine(error);
    loaded.showInvalidAnalysisEngine(error, "builtin");
    await Promise.resolve();
    assert.match(messages[0], /cannot start/);
    assert.match(messages[1], /remains builtin/);
    assert.deepEqual(commands, [
      ["workbench.action.openSettings", "@id:cInsight.engine"],
      ["workbench.action.openSettings", "@id:cInsight.engine"],
    ]);
  });

  it("keeps generic background and UI configuration reads independent of an invalid engine", () => {
    const keys: string[] = [];
    const config = load("src/configuration/configuration.ts", { "node:path": path, vscode: { workspace: {
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => { keys.push(key); if (key === "engine") throw new Error("Invalid engine"); return fallback; } }),
    } } });
    assert.equal(config.readConfiguration().followCursor, true);
    assert(!keys.includes("engine"));
  });

  it("rejects invalid startup before touching external engines and uses only the builtin context key", async () => {
    const calls: string[] = [], contexts: unknown[][] = [];
    const loaded = load("src/activation/runtimeInitialization.ts", {
      vscode: { commands: { executeCommand: async (...args: unknown[]) => { contexts.push(args); } } },
      "../analysis/analysisEngineModel": engineModel,
      "../analysis/enginePresentation": { analysisEngineDisplayName: (value: string) => value },
      "../analysis/microsoftSemanticProvider": { MicrosoftSemanticProvider: class { async activate() { calls.push("microsoft"); } } },
      "../ids": ids,
    });
    const manager = { start: async () => { calls.push("clangd"); }, useMicrosoftProvider: () => { calls.push("useMicrosoft"); } };
    const output = { info: (_module: string, line: string) => calls.push(line) };
    await assert.rejects(loaded.startAnalysisEngine("tree-sitter", manager, output, () => calls.push("notice")), engineModel.InvalidAnalysisEngineError);
    assert.equal(calls.length, 0);
    await loaded.startAnalysisEngine("builtin", manager, output, () => calls.push("notice"));
    assert.deepEqual(calls, ["Analysis engine: Built-in Index"]);
    await loaded.initializeContextKeys("builtin");
    assert(contexts.some(args => args[1] === "cInsight.builtinEngine" && args[2] === true));
    assert(contexts.every(args => args[1] !== "cInsight.treeSitterEngine"));
  });

  it("contributes localized engine labels while retaining technical Tree-sitter assets", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    const engine = manifest.contributes.configuration.properties["cInsight.engine"];
    assert.deepEqual(engine.enum, ["clangd", "microsoft", "builtin"]);
    assert.equal(engine.default, "clangd");
    assert.equal(engine.enumItemLabels[2], "%configuration.cInsight.engine.enumItemLabel.2%");
    for (const [file, expected] of [["package.nls.json", "Built-in Index"], ["package.nls.zh-cn.json", "内置索引"]]) {
      assert.equal(JSON.parse(readFileSync(file, "utf8"))["configuration.cInsight.engine.enumItemLabel.2"], expected);
    }
    assert.equal(manifest.dependencies["web-tree-sitter"], "0.27.2");
    assert(manifest.files.includes("dist/tree-sitter/*.wasm"));
  });
});
