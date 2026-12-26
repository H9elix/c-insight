import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main() {
  const project = resolve(__dirname, "../../..");
  const folder = await mkdtemp(join(tmpdir(), "c-insight-color-test-"));
  process.env.LD_LIBRARY_PATH = [join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
  const workspace = join(folder, "sample.code-workspace");
  const launch = (args: string[], phase: string) => runTests({
    version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0",
    vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
    extensionDevelopmentPath: project, extensionTestsPath: join(__dirname, "suite/editorColors.js"),
    launchArgs: [...args, "--disable-workspace-trust"], extensionTestsEnv: { COLOR_TEST: phase },
  });
  try {
    const initial = isolatedTestLaunchArgs(folder);
    const profile = join(initial.find(arg => arg.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length), "User");
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, "settings.json"), JSON.stringify({ "cInsight.engine": "builtin" }));
    await launch(initial, "folder");
    await writeFile(workspace, JSON.stringify({ folders: [{ path: "." }], settings: {
      "cInsight.engine": "builtin", "cInsight.codePreview.colorScheme": "source-dark",
      "editor.semanticTokenColorCustomizations": { rules: { "function:c": "#110011" } },
      "editor.semanticHighlighting.enabled": false,
    }}));
    const args = isolatedTestLaunchArgs(workspace);
    await launch(args, "enable");
    await launch(args, "restore");
  } finally { await rm(folder, { recursive: true, force: true }); }
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
