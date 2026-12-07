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
  runInNewContext(compiled, { module, exports: module.exports, require: (id: string) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  } });
  return module.exports;
}

describe("explicit analysis engine configuration", () => {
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
    const loaded = load("src/analysis/analysisEngine.ts", { vscode, "./analysisEngineModel": engineModel });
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
    const output = { appendLine: (line: string) => calls.push(line) };
    await assert.rejects(loaded.startAnalysisEngine("tree-sitter", manager, output, () => calls.push("notice")), engineModel.InvalidAnalysisEngineError);
    assert.equal(calls.length, 0);
    await loaded.startAnalysisEngine("builtin", manager, output, () => calls.push("notice"));
    assert.deepEqual(calls, ["Analysis engine: Built-in Index (initialized on first query)"]);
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
