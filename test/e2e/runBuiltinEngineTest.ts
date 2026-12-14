import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { runTests } from "@vscode/test-electron";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main(): Promise<void> {
  const project = path.resolve(__dirname, "../../..");
  const temporary = await mkdtemp(path.join(os.tmpdir(), "c-insight-builtin-host-"));
  process.env.LD_LIBRARY_PATH = [path.join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  try {
    await mkdir(path.join(temporary, ".vscode"));
    const settings = {
      "cInsight.engine": "builtin", "cInsight.clangd.path": "/deliberately-unavailable/clangd",
      "cInsight.followCursor": false, "cInsight.session.restore": false, "cInsight.codePreview.semanticHighlighting": true,
      "files.exclude": { "**/excluded.c": true },
    };
    await writeFile(path.join(temporary, ".vscode/settings.json"), JSON.stringify(settings));
    const workspace = path.join(temporary, "fixture.code-workspace");
    await writeFile(workspace, JSON.stringify({ folders: [{ path: "." }], settings }));
    for (const [name, text] of Object.entries({
      "api.h": "int report(int value);\n", "api.c": "int report(int value) { return value; }\n",
      "main.c": '#include "api.h"\nint main(void) { report(1); report(2); return 0; }\n',
      "excluded.c": "int hidden_from_index;\n",
      "macros.c": "void target(void) {}\n#define ALIAS target\nvoid direct(void) { target(); }\nvoid indirect(void) { ALIAS(); }\n",
      "macro-shadow.c": "void sink(int value);\n#define TRACE(x) sink(x)\nvoid first(void) { TRACE(1); }\nvoid second(void) { int TRACE = 0; TRACE(2); TRACE++; }\n",
      "overlap.c": "int disk_overlap;\n",
      "boards.h": "void board_init(void);\n",
      "boards.c": "#include \"boards.h\"\nvoid boot(void) { board_init(); }\n",
      "board_a.c": "void board_init(void) {}\n",
      "board_b.c": "void board_init(void) {}\n",
      "private.c": "static void board_init(void) {}\nvoid board_init_alt(void) {}\n",
    })) await writeFile(path.join(temporary, name), text);
    await runTests({ version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0", vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: project, extensionTestsPath: path.join(__dirname, "suite/builtinEngine.js"), launchArgs: [...isolatedTestLaunchArgs(workspace), "--disable-workspace-trust"] });
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
void main().catch((error: unknown) => { console.error("Built-in Index Extension Host test failed:", error); process.exitCode = 1; });
