import * as path from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { runTests } from "@vscode/test-electron";
import iconv from "iconv-lite";
import { isolatedTestLaunchArgs } from "./testLaunchArgs";

async function main(): Promise<void> {
  const project = path.resolve(__dirname, "../../..");
  process.env.LD_LIBRARY_PATH = [path.join(project, ".vscode-test/runtime-libs/usr/lib/x86_64-linux-gnu"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  const root = await mkdtemp(path.join(tmpdir(), "c-insight-macro-encoding-e2e-"));
  try {
    const cases = ["gbk-c", "gbk-cpp", "gb2312-crlf", "gb18030", "utf8", "ascii", "gbk-after", "gbk space"];
    const entries = [];
    for (const name of cases) {
      const directory = path.join(root, name); await mkdir(directory);
      const comment = name === "ascii" ? "/* ASCII comment */\n" : "/* 中文注释 */\n";
      const definitions = "#if !CI_PROBE_PLATFORM\n#error Missing compile context\n#endif\n#define CHECK(p) (p)\n#define VALUE 1\n";
      let header = name === "gbk-after" ? definitions + comment : comment + definitions;
      if (name === "gb2312-crlf") header = header.replaceAll("\n", "\r\n");
      const encoding = name === "utf8" || name === "ascii" ? "utf8" : name.startsWith("gb2312") ? "gb2312" : name === "gb18030" ? "gb18030" : "gbk";
      await writeFile(path.join(directory, `${name}.h`), iconv.encode(header, encoding));
      await writeFile(path.join(directory, "a.c"), `#include "${name}.h"\nint first(void) { return CHECK(VALUE); }\nint second(void) { return CHECK(2); }\n`);
      entries.push({ directory, file: path.join(directory, "a.c"), arguments: name === "gbk-cpp"
        ? ["c++", "-x", "c++", "-std=c++17", "-DCI_PROBE_PLATFORM=1", "-c", "a.c"]
        : ["cc", "-std=c17", "-DCI_PROBE_PLATFORM=1", "-c", "a.c"] });
    }
    await writeFile(path.join(root, "compile_commands.json"), JSON.stringify(entries));
    await mkdir(path.join(root, ".vscode"));
    await writeFile(path.join(root, ".vscode/settings.json"), JSON.stringify({
      "cInsight.engine": "clangd", "cInsight.clangd.path": process.env.CINSIGHT_TEST_CLANGD20 || "/usr/bin/clangd-20",
      "cInsight.compileCommandsDir": root, "cInsight.followCursor": false,
      "cInsight.analysis.maximumConcurrentRequests": 1, "cInsight.analysis.maximumBackgroundRequests": 1,
      "cInsight.clangd.macroEncodingFallback": true, "files.encoding": "gbk", "files.autoGuessEncoding": false,
    }));
    await runTests({ version: process.env.C_INSIGHT_VSCODE_TEST_VERSION ?? "1.130.0",
      vscodeExecutablePath: process.env.C_INSIGHT_VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: project, extensionTestsPath: path.join(__dirname, "suite/macroEncoding.js"),
      launchArgs: [...isolatedTestLaunchArgs(root), "--disable-workspace-trust"] });
  } finally { await rm(root, { recursive: true, force: true }); }
}
void main().catch((error: unknown) => { console.error("Macro encoding Extension Host test failed:", error); process.exitCode = 1; });
