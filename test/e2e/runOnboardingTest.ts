import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  const project = path.resolve(__dirname, "../../..");
  const root = await mkdtemp(path.join(tmpdir(), "c-insight-onboarding-"));
  const folder = path.join(root, "project");
  process.env.LD_LIBRARY_PATH = [path.join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  try {
    await mkdir(folder);
    await writeFile(path.join(folder, "main.c"), "int main(void) { return 0; }\n");
    for (const phase of ["select", "defer", "build", "upgrade", "clangd", "microsoft"]) {
      const recovery = phase === "clangd" || phase === "microsoft";
      const profile = recovery || phase === "upgrade" ? phase : "new";
      if (recovery) {
        await writeFile(path.join(folder, ".vscode/settings.json"), JSON.stringify({
          "cInsight.engine": phase, "cInsight.clangd.path": path.join(folder, "missing-clangd"),
          "cInsight.session.restore": false, "cInsight.backgroundIndex": false,
        }));
      }
      await runTests({
        version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0",
        vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
        extensionDevelopmentPath: project, extensionTestsPath: path.join(__dirname, recovery ? "suite/statusActions.js" : "suite/onboarding.js"),
        extensionTestsEnv: { C_INSIGHT_ONBOARDING_PHASE: phase },
        launchArgs: [folder, "--user-data-dir=" + path.join(root, profile), "--extensions-dir=" + path.join(root, "extensions"),
          "--disable-extensions", "--disable-gpu", "--no-sandbox", "--disable-workspace-trust", "--skip-welcome"],
      });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}
void main().catch(error => { console.error("Onboarding host failed:", error); process.exitCode = 1; });
