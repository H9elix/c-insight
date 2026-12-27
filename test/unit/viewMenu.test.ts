import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { matchesPaneCondition } from "../../src/combined/combinedModel";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
describe("view discovery menu contracts", () => {
  it("offers the catalog once in the overflow for all C Insight views, not unrelated views", () => {
    const entries = manifest.contributes.menus["view/title"].filter((item: any) => item.command === "cInsight.openView");
    assert.equal(entries.length, 1);
    assert(!entries[0].group.startsWith("navigation"));
    for (const {id} of manifest.contributes.views.cInsight) assert(matchesPaneCondition(entries[0].when, id, {}), id);
    assert(!matchesPaneCondition(entries[0].when, "cInsightOther.preview", {}));
  });
  it("keeps seven ordered top-level entries and moves six navigation actions to a localized submenu", () => {
    const items = manifest.contributes.menus["editor/context"];
    assert.deepEqual(items.map((item: any) => item.command ?? item.submenu), ["cInsight.openView", "cInsight.bookmarks.addCurrent",
      "cInsight.includeHierarchy.showIncludes", "cInsight.includeHierarchy.showIncludedBy", "cInsight.relationshipGraph.show", "cInsight.relationshipGraph.showFile", "cInsight.symbolNavigation"]);
    assert(items.every((item: any) => item.when === "resourceLangId == c || resourceLangId == cpp || resourceLangId == objective-c || resourceLangId == objective-cpp"));
    const navigation = manifest.contributes.menus["cInsight.symbolNavigation"];
    assert.deepEqual(navigation.map((item: any) => item.command), ["cInsight.goToDefinition", "cInsight.findReferences", "cInsight.showIncomingCalls", "cInsight.showOutgoingCalls", "cInsight.typeHierarchy.showSupertypes", "cInsight.typeHierarchy.showSubtypes"]);
    assert.equal(navigation[2].when, "resourceLangId == c || resourceLangId == cpp");
    assert.equal(navigation[4].when, "resourceLangId == cpp || resourceLangId == objective-cpp");
    assert.match(manifest.contributes.submenus.find((menu: any) => menu.id === "cInsight.symbolNavigation").label, /^%.+%$/);
  });
  it("separates all seven entries into an early group after clangd's source/header navigation anchor", () => {
    // vscode-clangd 0.6.0 contributes Switch Between Source/Header at 0_navigation@5.
    // This is a declarative ordering contract; desktop menu rendering is checked manually.
    const items = manifest.contributes.menus["editor/context"];
    assert.deepEqual(items.map((item: any) => item.group), Array.from({length: 7}, (_, index) => `0_navigation_cInsight@${index + 1}`));
    const group = items[0].group.split("@")[0];
    assert.notEqual(group, "0_navigation", "A distinct group lets VS Code render a native separator");
    assert("0_navigation".localeCompare(group) < 0, "C Insight must follow the source/header switch group");
    assert(group.localeCompare("1_modification") < 0, "C Insight must stay in the early navigation area");
    assert(!items.some((item: any) => item.command?.startsWith("clangd.") || item.command?.startsWith("C_Cpp.")),
      "Positioning must not duplicate or replace another extension's command");
  });
  it("retains the Command Palette and definition/reference shortcuts", () => {
    const restricted = new Set((manifest.contributes.menus.commandPalette ?? []).map((item: any) => item.command));
    for (const command of ["cInsight.openView", "cInsight.goToDefinition", "cInsight.findReferences", "cInsight.showIncomingCalls", "cInsight.showOutgoingCalls"]) {
      assert(!restricted.has(command), `Index-maintenance conditions must not hide ${command}`);
    }
    assert(manifest.contributes.keybindings.some((item: any) => item.command === "cInsight.goToDefinition" && item.key.toLowerCase() === "f12"));
    assert(manifest.contributes.keybindings.some((item: any) => item.command === "cInsight.findReferences" && item.key.toLowerCase() === "shift+f12"));
  });
  it("documents localized submenu ancestry, not the internal menu ID", () => {
    for (const [language, path] of [["zh-CN", "编辑器右键菜单 → C Insight：符号导航"], ["en", "Editor context menu → C Insight: Symbol Navigation"]]) {
      const guide = readFileSync(`docs/user/user-guide.${language}.md`, "utf8");
      const row = guide.split("\n").find(line => line.includes("`cInsight.goToDefinition`"));
      assert(row); assert(row.includes(path)); assert(!row.includes("cInsight.symbolNavigation"));
    }
  });
});
