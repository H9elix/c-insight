import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const destination = resolve("dist/tree-sitter");
await mkdir(destination, { recursive: true });
for (const [dependency, file] of [
  ["web-tree-sitter", "web-tree-sitter.wasm"], ["tree-sitter-c", "tree-sitter-c.wasm"],
  ["tree-sitter-cpp", "tree-sitter-cpp.wasm"],
]) await copyFile(resolve("node_modules", dependency, file), resolve(destination, file));
