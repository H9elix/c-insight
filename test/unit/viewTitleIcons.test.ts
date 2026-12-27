import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface CommandContribution {
  command: string;
  icon?: string;
}

interface ViewTitleMenu {
  command: string;
  when: string;
  group?: string;
}

const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
  contributes: {
    commands: CommandContribution[];
    menus: { "view/title": ViewTitleMenu[] };
  };
};

describe("view title icon contract", () => {
  it("pairs every collapse action with expand at the same position", () => {
    const actions = manifest.contributes.menus["view/title"];
    const collapses = actions.filter(item => item.command.endsWith(".collapseAll"));
    assert.equal(collapses.length, 10);
    for (const collapse of collapses) {
      const view = collapse.command.split(".collapseAll")[0];
      const expand = actions.find(item => item.command === view + ".expandAll");
      assert.equal(expand?.group, collapse.group);
      assert(collapse.when.endsWith(view + "HasBranches && " + view + "Expanded"));
      assert.equal(expand?.when, collapse.when.replace(view + "Expanded", "!" + view + "Expanded"));
    }
  });

  it("gives every primary view-title action a Theme Icon", () => {
    const css = readFileSync("node_modules/@vscode/codicons/dist/codicon.css", "utf8");
    const used = new Map<string, string>();
    const commands = new Map(
      manifest.contributes.commands.map((command) => [
        command.command,
        command,
      ]),
    );
    const primaryActions = manifest.contributes.menus["view/title"].filter(
      (item) => item.group === "navigation" ||
        item.group?.startsWith("navigation@"),
    );

    for (const action of primaryActions) {
      const contribution = commands.get(action.command);
      assert.ok(contribution, `Missing command contribution: ${action.command}`);
      assert.match(
        contribution.icon ?? "",
        /^\$\([a-z0-9-]+\)$/,
        `Primary view-title action falls back to text: ${action.command}`,
      );
      const icon = contribution.icon!.slice(2, -1);
      assert(css.includes(".codicon-" + icon + ":before"), `Missing codicon: ${action.command} (${icon})`);
      const key = action.when.split(" && ")[0] + ":" + icon;
      assert(!used.has(key), `Duplicate icon for ${action.command} and ${used.get(key)}`);
      used.set(key, action.command);
    }
  });
});
