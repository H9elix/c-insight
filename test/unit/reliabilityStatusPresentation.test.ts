import assert from "node:assert/strict";
import { english } from "./analysisMessages";
import { describe, it } from "node:test";
import { initialIndexProgress } from "../../src/clangd/indexProgress";
import { builtinWaitingState, emptyBuiltinStats, type BuiltinIndexStats } from "../../src/builtin/model";
import { builtinReliability, evaluateReliability } from "../../src/diagnostics/analysisReliability";
import { reliabilityStatusPresentation } from "../../src/diagnostics/reliabilityStatusPresentation";

describe("reliability status bar presentation", () => {
  const ready = { ...emptyBuiltinStats(), state: "ready" as const, available: true };
  it("distinguishes a lazy load from invalidation, live work, consent and failure", () => {
    const idle = { ...emptyBuiltinStats(), pendingChanges: true };
    const blocked = { ...idle, state: "indexing" as const, available: false, skipped: 2 };
    assert.equal(builtinWaitingState(idle), "load");
    assert.equal(builtinWaitingState(blocked), "update");
    assert.equal(builtinReliability(english, blocked).issues.some(i => i.code === "source-index-partial"), false);
    assert.equal(builtinWaitingState({ ...blocked, progress: { operation: "check", phase: "scanning", elapsedMs: 5 } }), undefined);
    assert.equal(builtinWaitingState({ ...idle, needsConsent: true }), undefined);
    assert.equal(builtinWaitingState({ ...idle, workerFailed: true }), undefined);
    assert.equal(builtinWaitingState(ready), undefined);
    assert.equal(builtinWaitingState({ ...blocked, updateError: "failed" }), undefined);
    assert.equal(builtinReliability(english, { ...blocked, updateError: "failed" }).level, "unavailable");
    assert.equal(builtinReliability(english, { ...ready, updateError: "failed" }).level, "limited");
  });
  it("treats builtin limitations as notes without changing result completeness", () => {
    for (const skipped of [0, 3]) {
      const reliability = builtinReliability(english, { ...ready, skipped, skipReasons: { binary: skipped } });
      const status = reliabilityStatusPresentation(english, reliability, initialIndexProgress(false));
      assert.equal(status.text, "$(check) C Insight");
      assert.equal(status.severity, "normal");
      assert.match(status.tooltip, /Macro expansion/);
      assert.equal(status.tooltip.includes("3 files were skipped"), skipped > 0);
      assert.equal(reliability.level, "limited");
      assert.equal(reliability.issues.length, skipped ? 2 : 1);
    }
  });
  it("counts only operational warnings and retains hard errors alongside notes", () => {
    const source = { ...ready, skipped: 2, skipReasons: { binary: 2 }, cacheWarning: "Cache unavailable" };
    const present = (stats: BuiltinIndexStats) => reliabilityStatusPresentation(english, builtinReliability(english, stats), initialIndexProgress(false));
    const status = present(source);
    assert.equal(status.text, "$(warning) C Insight: 1 issue");
    assert.equal(status.severity, "warning");
    assert.match(status.tooltip, /Cache unavailable/);
    assert.match(status.tooltip, /2 files were skipped/);
    assert.equal(present({ ...source, updateError: "failed" }).text, "$(warning) C Insight: 2 issues");
    assert.equal(present({ ...source, state: "failed", available: false }).severity, "error");
  });
  it("warns once only when non-binary sources are omitted, regardless of budget occupancy", () => {
    const present = (stats: BuiltinIndexStats) => reliabilityStatusPresentation(english, builtinReliability(english, stats), initialIndexProgress(false));
    assert.equal(present({ ...ready, maximumBytes: 100, modelBytes: 100 }).severity, "normal");
    const source = { ...ready, maximumBytes: 100, modelBytes: 40, skipped: 3, skipReasons: { binary: 1, budget: 1, parse: 1 } };
    assert.equal(present(source).text, "$(warning) C Insight: 1 issue");
    assert.equal(present({ ...source, cacheWarning: "failed" }).text, "$(warning) C Insight: 2 issues");
    assert.equal(present({ ...source, ignoredReasons: { budget: 1 } }).severity, "warning");
    assert.equal(present({ ...source, ignoredReasons: { budget: 1, parse: 1 } }).severity, "normal");
  });
  it("shows background source updates without marking the index unavailable", () => {
    const result = reliabilityStatusPresentation(english, { level: "limited", issues: [{ code: "source-index-updating", message: "Queries may use the last committed index" }] }, initialIndexProgress(true));
    assert.match(result.text, /Updating index/); assert.match(result.tooltip, /last committed/); assert.equal(result.severity, "normal");
    assert.equal(result.indexing, true);
  });
  it("marks only indexing for yellow progress, separately from actionable warnings", () => {
    for (const clangdState of ["locating", "starting", "restarting", "indexing"]) {
      for (const hasCompilationDatabase of [true, false]) {
        const health = evaluateReliability(english, { clangdState, hasCompilationDatabase,
          indexStatus: clangdState === "indexing" ? "indexing" : "idle",
          currentSourceFile: false, hasCompileCommand: false, missingIncludes: 0 });
        const status = reliabilityStatusPresentation(english, health, undefined);
        assert.equal(Boolean(status.indexing), clangdState === "indexing");
        assert.equal(status.severity, hasCompilationDatabase ? "normal" : "warning");
        assert.match(status.text, /sync~spin/);
      }
    }
  });
  it("shows a compact ready state", () => {
    const result = reliabilityStatusPresentation(english,
      { level: "reliable", issues: [] },
      initialIndexProgress(true),
    );
    assert.equal(result.text, "$(check) C Insight");
    assert.equal(result.severity, "normal");
  });

  it("prioritizes unavailable clangd over indexing", () => {
    const result = reliabilityStatusPresentation(english,
      {
        level: "unavailable",
        issues: [
          {
            code: "clangd-not-ready",
            message: "clangd is failed",
          },
        ],
      },
      {
        status: "indexing",
        percentage: 25,
        updatedAt: 1,
      },
    );
    assert.equal(result.text, "$(error) C Insight unavailable");
    assert(!result.indexing);
    assert.equal(result.severity, "error");
  });

  it("shows live indexing percentage before other limited issues", () => {
    const result = reliabilityStatusPresentation(english,
      {
        level: "limited",
        issues: [
          {
            code: "indexing",
            message: "Background indexing is in progress",
          },
          {
            code: "no-compilation-database",
            message: "No compilation database",
          },
        ],
      },
      {
        status: "indexing",
        percentage: 42.4,
        updatedAt: 1,
      },
    );
    assert.equal(result.text, "$(sync~spin) C Insight: Indexing 42%");
    assert.equal(result.indexing, true);
    assert.equal(result.severity, "warning");
    assert.match(result.tooltip, /No compilation database/);
  });

  it("shows the number of non-indexing project issues", () => {
    const result = reliabilityStatusPresentation(english,
      {
        level: "limited",
        issues: [
          {
            code: "no-compile-command",
            message: "No compile command",
          },
        ],
      },
      initialIndexProgress(true),
    );
    assert.equal(result.text, "$(warning) C Insight: 1 issue");
    assert.equal(result.severity, "warning");
  });
});
