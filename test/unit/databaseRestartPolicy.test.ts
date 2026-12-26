import assert from "node:assert/strict";
import { it } from "node:test";
import { commandDigest, databaseChange, idleSeconds, restartDeadline } from "../../src/clangd/databaseRestartPolicy";

const row = { directory: "/src", file: "a.c", arguments: ["cc", "-DA=1", "-UA", "a.c"] };
const second = { ...row, arguments: ["cc", "-DB", "a.c"] };
const loaded = { path: "compile_commands.json", digest: commandDigest([row, second]) };

it("CI-REG-066 ignores formatting and key order, preserves command, duplicate and argument order", () => {
  assert.ok(loaded.digest);
  const reordered = { file: row.file, arguments: row.arguments, directory: row.directory };
  assert.equal(commandDigest(JSON.parse(JSON.stringify([reordered, second], null, 4))), loaded.digest);
  for (const rows of [[row], [row, row], [second, row], [{ ...row, directory: "/else" }, second],
    [{ ...row, arguments: ["cc", "-UA", "-DA=1", "a.c"] }, second], [{ ...row, file: "b.c" }, second]]) {
    assert.equal(databaseChange(loaded, { ...loaded, digest: commandDigest(rows) }), "changed");
  }
  assert.equal(databaseChange(loaded, { ...loaded, path: "build/compile_commands.json" }), "changed");
  assert.equal(databaseChange(loaded, { ...loaded }), "unchanged");
  assert.equal(databaseChange({}, loaded), "created");
  assert.equal(databaseChange(loaded, {}), "deleted");
  assert.equal(databaseChange(undefined, loaded), "unknown");
  assert.equal(databaseChange({ path: loaded.path }, loaded), "unknown");
  assert.equal(databaseChange(loaded, { path: loaded.path }), "invalid");
  assert.equal(commandDigest([{ directory: ".", file: "a.c" }]), undefined);
  assert.equal(commandDigest([{ ...row, arguments: [] }]), undefined);
  assert.ok(commandDigest([{ directory: ".", file: "a.c", command: "cc a.c" }]));
});

it("overlaps database stability, edit idle and cooldown without forcing a restart during edits", () => {
  const never = -Infinity;
  assert.equal(idleSeconds(undefined), 15);
  assert.equal(idleSeconds(0), 5);
  assert.equal(idleSeconds(600), 300);
  assert.equal(restartDeadline(1000, never, never, 15), 6000);
  assert.equal(restartDeadline(1000, 100, never, 15), 15100);
  assert.equal(restartDeadline(1000, 3000, 0, 15), 60000);
  assert.equal(restartDeadline(58000, 3000, 0, 15), 63000);
  assert.equal(restartDeadline(1000, 600000, 0, 15), 615000);
});
