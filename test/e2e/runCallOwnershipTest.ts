import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runTests } from "@vscode/test-electron";
import { resolveCpptoolsExtensionPath } from "./cpptoolsExtensionPath";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main(): Promise<void> {
  const project = path.resolve(__dirname, "../../..");
  process.env.LD_LIBRARY_PATH = [path.join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  const engines = ["builtin", "clangd", "microsoft"];
  if (process.env.C_INSIGHT_CALL_ENGINE && !engines.includes(process.env.C_INSIGHT_CALL_ENGINE)) {
    throw new Error("Expected C_INSIGHT_CALL_ENGINE=builtin, clangd or microsoft");
  }
  for (const engine of engines) {
    if (process.env.C_INSIGHT_CALL_ENGINE && engine !== process.env.C_INSIGHT_CALL_ENGINE) continue;
    const folder = await mkdtemp(path.join(os.tmpdir(), "ci-call-owners-"));
    try {
      await mkdir(path.join(folder, ".vscode"));
      await copyFile(path.join(project, "test/fixtures/call-ownership/main.c"), path.join(folder, "main.c"));
      await writeFile(path.join(folder, "compile_commands.json"), JSON.stringify([{ directory: folder, file: "main.c", arguments: ["cc", "-std=c11", "-c", "main.c"] }]));
      await writeFile(path.join(folder, ".vscode/settings.json"), JSON.stringify({
        "cInsight.engine": engine, "cInsight.followCursor": false, "cInsight.session.restore": false,
        "cInsight.clangd.path": process.env.CINSIGHT_TEST_CLANGD20 ?? process.env.CINSIGHT_TEST_CLANGD ?? "clangd",
        "C_Cpp.intelliSenseEngine": "default", "C_Cpp.default.compileCommands": [path.join(folder, "compile_commands.json")],
      }));
      await runTests({
        vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
        extensionDevelopmentPath: engine === "microsoft" ? [project, resolveCpptoolsExtensionPath()] : project,
        extensionTestsPath: path.join(__dirname, "suite/callOwnership.js"),
        launchArgs: [...isolatedTestLaunchArgs(folder), "--disable-workspace-trust"],
      });
    } finally { await rm(folder, { recursive: true, force: true }); }
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
