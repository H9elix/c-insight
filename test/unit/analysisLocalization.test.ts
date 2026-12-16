import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compilationDatabaseChangePresentation } from "../../src/analysis/enginePresentation";
import { deriveMicrosoftProviderStatus } from "../../src/analysis/microsoftProviderStatusModel";
import { CACHE_WARNINGS } from "../../src/builtin/cachePolicy";
import { emptyBuiltinStats } from "../../src/builtin/model";
import { builtinReliability, evaluateReliability } from "../../src/diagnostics/analysisReliability";
import { reliabilityStatusPresentation } from "../../src/diagnostics/reliabilityStatusPresentation";
import { chinese, english } from "./analysisMessages";

const ready = {
  clangdState: "ready", indexStatus: "idle" as const, currentSourceFile: true,
  hasCompilationDatabase: true, hasCompileCommand: true, missingIncludes: 0,
};

describe("analysis messages in Simplified Chinese (CI-REG-044)", () => {
  it("renders ready, transition and failure text without English fragments", () => {
    const status = (clangdState: string) => reliabilityStatusPresentation(chinese,
      evaluateReliability(chinese, { ...ready, clangdState }), undefined);
    assert.equal(status("ready").tooltip, "C Insight 分析可靠性\n\n工程分析已就绪。");
    const initial = reliabilityStatusPresentation(chinese, { level: "unavailable", activity: "starting", issues: [] }, undefined);
    assert.match(initial.tooltip, /正在启动/);
    assert.doesNotMatch(initial.tooltip, /已就绪/);
    for (const [state, label] of [["starting", "正在启动"], ["restarting", "正在重启"]]) {
      assert(status(state).text.endsWith(label));
      assert(status(state).tooltip.includes(label + " clangd"));
    }
    assert.equal(status("failed").text, "$(error) C Insight 不可用");
    assert.match(status("failed").tooltip, /clangd 启动失败/);
  });

  it("translates actionable counts and reasons but keeps Indexing and percentages", () => {
    const missing = evaluateReliability(chinese, { ...ready, hasCompilationDatabase: false });
    const one = reliabilityStatusPresentation(chinese, missing, undefined);
    assert.equal(one.text, "$(warning) C Insight: 1 个问题");
    assert.match(one.tooltip, /未找到编译数据库/);
    const two = evaluateReliability(chinese, { ...ready, hasCompileCommand: false, missingIncludes: 3 });
    const warnings = reliabilityStatusPresentation(chinese, two, undefined);
    assert.match(warnings.text, /2 个问题/);
    assert.match(warnings.tooltip, /当前源文件没有对应的编译命令/);
    assert.match(warnings.tooltip, /3 条头文件缺失诊断/);
    const work = evaluateReliability(chinese, { ...ready, indexStatus: "indexing", indexPercentage: 42 });
    const progress = reliabilityStatusPresentation(chinese, work, { status: "indexing", percentage: 42, updatedAt: 1 });
    assert.match(progress.text, /Indexing 42%/);
    assert.match(progress.tooltip, /正在后台建立索引（42%）/);
    assert.equal(progress.severity, "normal");
  });

  it("renders worker warnings without changing the raw log or unknown errors", () => {
    for (const cacheWarning of Object.values(CACHE_WARNINGS)) {
      const stats = { ...emptyBuiltinStats(), state: "ready" as const, cacheWarning };
      const issue = builtinReliability(chinese, stats).issues.find(i => i.code === "source-index-cache");
      assert.match(issue!.message, /索引仅保存在内存中/);
      assert.equal(builtinReliability(english, stats).issues.find(i => i.code === "source-index-cache")?.message, cacheWarning);
      assert.equal(stats.cacheWarning, cacheWarning);
    }
    assert(builtinReliability(chinese, { ...emptyBuiltinStats(), cacheWarning: "OS: EIO" })
      .issues.some(i => i.message === "OS: EIO"));
  });

  it("localizes Microsoft startup causes while retaining settings and extension IDs", () => {
    const state = { extensionInstalled: true, extensionActive: false, intelliSenseEngine: "default", conflicts: [] };
    assert.match(deriveMicrosoftProviderStatus(chinese, { ...state, extensionInstalled: false }).detail, /未安装 Microsoft C\/C\+\+/);
    assert.match(deriveMicrosoftProviderStatus(chinese, { ...state, intelliSenseEngine: "disabled" }).detail, /C_Cpp.intelliSenseEngine 已禁用/);
    assert.match(deriveMicrosoftProviderStatus(chinese, { ...state, conflicts: ["llvm-vs-code-extensions.vscode-clangd"] }).detail,
      /冲突：llvm-vs-code-extensions.vscode-clangd/);
  });

  it("keeps database actions independent of translated button labels", () => {
    for (const change of ["created", "changed", "deleted"] as const) {
      const clangd = compilationDatabaseChangePresentation(chinese, "clangd", change);
      const microsoft = compilationDatabaseChangePresentation(chinese, "microsoft", change);
      assert.match(clangd.message, /编译数据库.*是否重启 clangd/);
      assert.deepEqual(clangd.primaryAction, { title: "重启 clangd", action: "restart" });
      assert.deepEqual(clangd.later, { title: "稍后", action: "later" });
      assert.match(microsoft.message, /Microsoft C\/C\+\+ 会自行重新加载配置/);
      assert.deepEqual(microsoft.primaryAction, { title: "重新加载窗口", action: "reload" });
      assert.equal(microsoft.primaryAction.action, compilationDatabaseChangePresentation(english, "microsoft", change).primaryAction.action);
    }
  });
});
