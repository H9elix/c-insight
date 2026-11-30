import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { analysisEngineDisplayName, compilationDatabaseChangePresentation } from "../../src/analysis/enginePresentation";
import { activeProviderConflicts } from "../../src/analysis/providerConflictModel";
import { evaluateReliability } from "../../src/diagnostics/analysisReliability";
import { reliabilityStatusPresentation } from "../../src/diagnostics/reliabilityStatusPresentation";
import { initialIndexProgress } from "../../src/clangd/indexProgress";
import { sessionForAnalysisEngine } from "../../src/session/workspaceSessionModel";

describe("standalone source-index integration contracts", () => {
  it("uses an independent engine identity without external-provider configuration actions", () => {
    assert.equal(analysisEngineDisplayName("tree-sitter"), "Tree-sitter source index");
    assert.doesNotMatch(compilationDatabaseChangePresentation("tree-sitter", "changed").message, /restart clangd/i);
    assert.deepEqual(activeProviderConflicts({ engine: "tree-sitter", llvmClangdActive: true, llvmClangdEnabled: true,
      microsoftCppActive: true, microsoftIntelliSenseEngine: "default" }), []);
  });
  it("reports syntax scope instead of a missing compile database and shows its own indexing activity", () => {
    const reliability = evaluateReliability({ clangdState: "indexing", engineLabel: "Tree-sitter source index", indexStatus: "indexing",
      hasCompilationDatabase: false, hasCompileCommand: false, currentSourceFile: true, missingIncludes: 0, syntaxOnly: true, sourceIndexSkipped: 2 });
    assert.equal(reliability.level, "limited");
    assert.deepEqual(reliability.issues.map(issue => issue.code), ["syntax-index", "source-index-partial", "indexing"]);
    assert.match(reliabilityStatusPresentation(reliability, initialIndexProgress(false)).text, /Indexing/);
  });
  it("isolates restored backend results and keeps clangd as the default", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    assert.equal(manifest.contributes.configuration.properties["cInsight.engine"].default, "clangd");
    assert(manifest.contributes.configuration.properties["cInsight.engine"].enum.includes("tree-sitter"));
    const result = sessionForAnalysisEngine({ format: "c-insight-workspace-session", version: 1, savedAt: 0, engine: "clangd",
      references: { query: "old", scope: "all", displayedLimit: 100 } }, "tree-sitter");
    assert.equal(result.snapshot.engine, "tree-sitter"); assert.equal(result.snapshot.references, undefined);
  });
  it("surfaces project-cache failures in the shared reliability status", () => {
    const result = evaluateReliability({ clangdState: "ready", indexStatus: "idle", hasCompilationDatabase: false,
      hasCompileCommand: false, currentSourceFile: true, missingIncludes: 0, syntaxOnly: true, sourceIndexCacheWarning: "Memory only" });
    assert.deepEqual(result.issues.map(issue => issue.code), ["syntax-index", "source-index-cache"]);
    assert.match(reliabilityStatusPresentation(result, initialIndexProgress(false)).tooltip, /Memory only/);
  });
  it("guards external semantic-token requests and packages only required WASM assets", () => {
    assert.match(readFileSync("src/views/codePreviewProvider.ts", "utf8"), /analysisEngine === "tree-sitter"\) return undefined/);
    const assets = readFileSync("scripts/copy-tree-sitter-assets.mjs", "utf8");
    assert.match(assets, /web-tree-sitter\.wasm/); assert.match(assets, /tree-sitter-cpp\.wasm/);
    assert.doesNotMatch(assets, /debug|\.node|\.tgz/);
  });
  it("waits for an idle foreground transaction before capturing immutable snapshot entries", () => {
    const source = readFileSync("src/builtin/indexWorker.ts", "utf8");
    const snapshot = source.slice(source.indexOf("async function saveSnapshot("));
    assert(snapshot.indexOf("while (foreground && current())") < snapshot.indexOf("const entries = [...disk.entries()]"));
    assert.match(snapshot, /while \(foreground && current\(\)\)[^\n]+\n\s*if \(!current\(\)\) return;\n\s*\/\/[^\n]+\n\s*const entries/);
  });
});
