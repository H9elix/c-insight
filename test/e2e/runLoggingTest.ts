import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { runTests } from "@vscode/test-electron";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main(): Promise<void> {
  const project = resolve(__dirname, "../../..");
  const dir = await mkdtemp(join(tmpdir(), "c-insight-logging-"));
  process.env.LD_LIBRARY_PATH = [join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  try {
    await mkdir(join(dir, ".vscode"));
    await mkdir(join(dir, "build"));
    await writeFile(join(dir, ".vscode/settings.json"), JSON.stringify({
      "cInsight.engine": "clangd", "cInsight.session.restore": false, "cInsight.followCursor": false,
    }));
    await writeFile(join(dir, "main.c"), "int main(void){return 0;}\n");
    const data = JSON.stringify([{directory: dir, file: "main.c", arguments: ["cc", "-DSECRET_VALUE=1", "-c", "main.c"]}]);
    for (const root of [dir, join(dir, "build")]) await writeFile(join(root, "compile_commands.json"), data);
    await runTests({version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0",
      vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: project, extensionTestsPath: join(__dirname, "suite/logging.js"),
      launchArgs: [...isolatedTestLaunchArgs(dir), "--disable-workspace-trust"]});
  } finally { await rm(dir, {recursive:true, force:true}); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
