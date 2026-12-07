import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { runTests } from "@vscode/test-electron";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main(): Promise<void> {
  const project = path.resolve(__dirname, "../../..");
  const temporary = await mkdtemp(path.join(os.tmpdir(), "c-insight-invalid-engine-host-"));
  process.env.LD_LIBRARY_PATH = [path.join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  try {
    await mkdir(path.join(temporary, ".vscode"));
    const marker = path.join(temporary, "clangd-was-started");
    const launcher = path.join(temporary, "fake-clangd");
    await writeFile(launcher, `#!/bin/sh\nprintf started > '${marker.replaceAll("'", "'\\''")}'\nexit 1\n`, { mode: 0o700 });
    await writeFile(path.join(temporary, ".vscode/settings.json"), JSON.stringify({
      "cInsight.engine": "tree-sitter", "cInsight.clangd.path": launcher,
      "cInsight.followCursor": false, "cInsight.session.restore": false,
    }));
    await runTests({ version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0", vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: project, extensionTestsPath: path.join(__dirname, "suite/engineConfiguration.js"), launchArgs: [...isolatedTestLaunchArgs(temporary), "--disable-workspace-trust"] });
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
void main().catch((error: unknown) => { console.error("Engine configuration Extension Host test failed:", error); process.exitCode = 1; });
