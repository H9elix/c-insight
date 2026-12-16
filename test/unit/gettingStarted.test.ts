import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

it("ships all six native walkthrough steps with matching localized actions, labels and illustrations", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const commands = new Set(manifest.contributes.commands.map((item: {command: string}) => item.command));
  const [guide] = manifest.contributes.walkthroughs;
  const locales = ["package.nls.json", "package.nls.zh-cn.json"].map(file => JSON.parse(readFileSync(file, "utf8")));
  assert.equal(guide.id, "gettingStarted");
  assert.equal(guide.steps.length, 6);
  assert(manifest.files.includes("media/onboarding/*.svg"));
  for (const step of guide.steps) {
    assert.equal(step.completionEvents.length, 1);
    assert.match(readFileSync(step.media.image, "utf8"), /^<svg/);
    const actions = locales.map(strings => {
      for (const key of [guide.title, guide.description, step.title, step.description, step.media.altText]) {
        assert(strings[key.slice(1, -1)]?.trim(), key);
      }
      const action = strings[step.description.slice(1, -1)].match(/\n\[.+?\]\(command:([\w.]+)\)$/)?.[1];
      assert(action && (commands.has(action) || action === "workbench.action.files.openFolder"));
      return action;
    });
    assert.equal(actions[0], actions[1]);
  }
});
