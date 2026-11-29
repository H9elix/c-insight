import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { languageClientMinimatchCompat } from "./languageclient-minimatch-compat.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/extension.ts"],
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
