import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { languageClientMinimatchCompat } from "./languageclient-minimatch-compat.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/extension.ts"],
  // The UMD entry passes require through a factory, hiding relative imports from esbuild.
  alias: { "jsonc-parser": "jsonc-parser/lib/esm/main.js" },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  outfile: "dist/extension.js",
  logLevel: "info",
  plugins: [languageClientMinimatchCompat(repositoryRoot)],
});
await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/diagnostics/databaseLogWorker.ts"],
  bundle: true, platform: "node", format: "cjs", outfile: "dist/databaseLogWorker.js",
});
await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/textSearch/searchWorker.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist/textSearchWorker.js",
  logLevel: "info",
});
await build({
  absWorkingDir: repositoryRoot, entryPoints: ["src/builtin/indexWorker.ts"], bundle: true,
  alias: { "web-tree-sitter": resolve(repositoryRoot, "node_modules/web-tree-sitter/web-tree-sitter.cjs") },
  platform: "node", format: "cjs", outfile: "dist/builtinIndexWorker.js", logLevel: "info",
});

await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/views/previewTextMateWorker.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist/previewTextMateWorker.js",
  logLevel: "info",
});
await mkdir(resolve(repositoryRoot, "dist/textmate"), { recursive: true });
await copyFile(
  resolve(repositoryRoot, "node_modules/vscode-oniguruma/release/onig.wasm"),
  resolve(repositoryRoot, "dist/textmate/onig.wasm"),
);
await copyFile(
  resolve(repositoryRoot, "node_modules/vscode-oniguruma/NOTICES.txt"),
  resolve(repositoryRoot, "dist/textmate/ONIGURUMA-NOTICES.txt"),
);
