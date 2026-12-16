import assert from "node:assert/strict";
import { english } from "./analysisMessages";
import { describe, it } from "node:test";
import {
  analysisReliabilityEqual,
  evaluateReliability,
} from "../../src/diagnostics/analysisReliability";

describe("analysis reliability", () => {
  it("reports macro encoding compatibility problems in the centralized reliability state", () => {
    const result = evaluateReliability(english, { clangdState: "ready", indexStatus: "idle", hasCompilationDatabase: true,
      currentSourceFile: false, hasCompileCommand: true, missingIncludes: 0, macroEncodingIssue: "Macro identity could not be verified" });
    assert.equal(result.level, "limited");
    assert.deepEqual(result.issues, [{ code: "macro-encoding", message: "Macro identity could not be verified" }]);
  });
  it("keeps the committed source index available while updating or after a build failure", () => {
    const state = { clangdState: "ready", indexStatus: "idle" as const, hasCompilationDatabase: false, currentSourceFile: true, hasCompileCommand: false, missingIncludes: 0, syntaxOnly: true };
    assert.equal(evaluateReliability(english, { ...state, sourceIndexUpdating: true }).level, "limited");
    assert(evaluateReliability(english, { ...state, sourceIndexUpdating: true }).issues.some(issue => issue.code === "source-index-updating"));
    assert(evaluateReliability(english, { ...state, sourceIndexUpdateError: true }).issues.some(issue => issue.code === "source-index-update-failed"));
  });
  it("reports reliable results when the project is ready and configured", () => {
    assert.deepEqual(
      evaluateReliability(english, {
        clangdState: "ready",
        indexStatus: "idle",
        hasCompilationDatabase: true,
        currentSourceFile: true,
        hasCompileCommand: true,
        missingIncludes: 0,
      }),
      { level: "reliable", issues: [] },
    );
  });

  it("combines incomplete-index and project-configuration warnings", () => {
    const result = evaluateReliability(english, {
      clangdState: "indexing",
      indexStatus: "indexing",
      indexPercentage: 42,
      hasCompilationDatabase: false,
      currentSourceFile: true,
      hasCompileCommand: false,
      missingIncludes: 2,
    });
    assert.equal(result.level, "limited");
    assert.deepEqual(
      result.issues.map((issue) => issue.code),
      ["indexing", "no-compilation-database", "missing-includes"],
    );
    assert.match(result.issues[0].message, /42%/);
  });

  it("treats a stopped or failed clangd as unavailable", () => {
    for (const clangdState of ["stopped", "starting", "restarting", "failed"]) {
      const result = evaluateReliability(english, {
        clangdState,
        indexStatus: "idle",
        hasCompilationDatabase: true,
        currentSourceFile: true,
        hasCompileCommand: true,
        missingIncludes: 0,
      });
      assert.equal(result.level, "unavailable");
      assert.equal(result.issues[0].code, "clangd-not-ready");
    }
  });

  it("distinguishes a missing current-file command from a missing database", () => {
    const result = evaluateReliability(english, {
      clangdState: "ready",
      indexStatus: "idle",
      hasCompilationDatabase: true,
      currentSourceFile: true,
      hasCompileCommand: false,
      missingIncludes: 0,
    });
    assert.equal(result.level, "limited");
    assert.deepEqual(
      result.issues.map((issue) => issue.code),
      ["no-compile-command"],
    );
  });

  it("compares reliability by visible issue content", () => {
    const first = {
      level: "limited" as const,
      issues: [{ code: "indexing" as const, message: "Indexing 42%" }],
    };
    assert.equal(analysisReliabilityEqual(first, { ...first, issues: [...first.issues] }), true);
    assert.equal(
      analysisReliabilityEqual(first, {
        ...first,
        issues: [{ ...first.issues[0], message: "Indexing 43%" }],
      }),
      false,
    );
  });
});
