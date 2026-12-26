import assert from "node:assert/strict";
import { english } from "./analysisMessages";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { analysisEngineDisplayName, compilationDatabaseChangePresentation } from "../../src/analysis/enginePresentation";
import { activeProviderConflicts } from "../../src/analysis/providerConflictModel";
import { builtinReliability, evaluateReliability } from "../../src/diagnostics/analysisReliability";
import { emptyBuiltinStats } from "../../src/builtin/model";
import { reliabilityStatusPresentation } from "../../src/diagnostics/reliabilityStatusPresentation";
import { initialIndexProgress } from "../../src/clangd/indexProgress";
import { sessionForAnalysisEngine } from "../../src/session/workspaceSessionModel";

describe("standalone source-index integration contracts", () => {
  it("warns on protection with a live index but reports a dead worker as unavailable", () => {
    for (const kind of ["token", "work", "heap"] as const) {
      const stats = { ...emptyBuiltinStats(), state: "ready" as const, available: true, protection: { kind, operation: "query", skipped: 3 } };
      const health = builtinReliability(english, stats);
      assert(health.issues.some(issue => issue.code === "source-index-protection"));
      assert.equal(reliabilityStatusPresentation(english, health, undefined).severity, "warning");
      const failed = builtinReliability(english, { ...stats, workerFailed: true, available: false });
      assert.equal(reliabilityStatusPresentation(english, failed, undefined).severity, "error");
    }
  });
  it("keeps the independent index while detecting competing editor services", () => {
    assert.equal(analysisEngineDisplayName("builtin"), "Built-in Index");
    assert.doesNotMatch(compilationDatabaseChangePresentation(english, "builtin", "changed").message, /restart clangd/i);
    assert.deepEqual(activeProviderConflicts({ engine: "builtin", llvmClangdActive: true, llvmClangdEnabled: true,
      microsoftCppActive: true, microsoftIntelliSenseEngine: "default" }), ["llvm-vs-code-extensions.vscode-clangd", "ms-vscode.cpptools"]);
  });
  it("reports syntax scope instead of a missing compile database and shows its own indexing activity", () => {
    const reliability = evaluateReliability(english, { clangdState: "indexing", engineLabel: "Built-in Index", indexStatus: "indexing",
      hasCompilationDatabase: false, hasCompileCommand: false, currentSourceFile: true, missingIncludes: 0, syntaxOnly: true, sourceIndexSkipped: 2 });
    assert.equal(reliability.level, "limited");
    assert.deepEqual(reliability.issues.map(issue => issue.code), ["syntax-index", "source-index-partial", "indexing"]);
    assert.match(reliabilityStatusPresentation(english, reliability, initialIndexProgress(false)).text, /Indexing/);
  });
  it("isolates restored backend results and keeps clangd as the default", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    assert.equal(manifest.contributes.configuration.properties["cInsight.engine"].default, "clangd");
    assert(manifest.contributes.configuration.properties["cInsight.engine"].enum.includes("builtin"));
    const result = sessionForAnalysisEngine({ format: "c-insight-workspace-session", version: 1, savedAt: 0, engine: "clangd",
      references: { query: "old", scope: "all", displayedLimit: 100 } }, "builtin");
    assert.equal(result.snapshot.engine, "builtin"); assert.equal(result.snapshot.references, undefined);
  });
  it("surfaces project-cache failures in the shared reliability status", () => {
    const result = evaluateReliability(english, { clangdState: "ready", indexStatus: "idle", hasCompilationDatabase: false,
      hasCompileCommand: false, currentSourceFile: true, missingIncludes: 0, syntaxOnly: true, sourceIndexCacheWarning: "Memory only" });
    assert.deepEqual(result.issues.map(issue => issue.code), ["syntax-index", "source-index-cache"]);
    assert.match(reliabilityStatusPresentation(english, result, initialIndexProgress(false)).tooltip, /Memory only/);
  });
  it("guards external semantic-token requests and packages only required WASM assets", () => {
    const preview = readFileSync("src/views/codePreviewProvider.ts", "utf8");
    assert.match(preview, /analysisEngine === "builtin"\) \{\s*const colors = this.analysis.builtinColors/);
    assert.match(preview, /if \(!data\) return [^;]+;\s*try \{ return decodeSemanticTokens\(data, builtinLegend/);
    const assets = readFileSync("scripts/copy-tree-sitter-assets.mjs", "utf8");
    assert.match(assets, /web-tree-sitter\.wasm/); assert.match(assets, /tree-sitter-cpp\.wasm/);
    assert.doesNotMatch(assets, /debug|\.node|\.tgz/);
  });
  it("waits for an idle foreground transaction before capturing immutable snapshot entries", () => {
    const source = readFileSync("src/builtin/indexWorker.ts", "utf8");
    const snapshot = source.slice(source.indexOf("async function saveSnapshot("));
    assert(snapshot.indexOf("while (foreground && current())") < snapshot.indexOf("const entries = [...disk.entries()]"));
    assert.match(snapshot, /while \(foreground && current\(\)\)[^\n]+\n\s*if \(!current\(\)\) return;\n\s*(?:\/\/[^\n]+\n\s*)?checkHeap\(release\);\s*const entries/);
  });
});
