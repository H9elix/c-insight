import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import iconv from "iconv-lite";

const require = createRequire(import.meta.url);
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require("vscode-jsonrpc/node");
const command = process.env.CINSIGHT_TEST_CLANGD20 || "/usr/bin/clangd-20";
const comments = "/**********************************************************************\n  File Name      : a.h\n  Author         : 作者中文注释\n  Description    : 中文描述\n******************************************************************************/\n";
const definitions = "#ifndef _A_H_\n#define _A_H_\n#define MY_ASSERT_POINT_RET(p) do{}while(0)\n#define OTHER_MACRO 1\n";
const source = '#include "a.h"\nint f(int *p){\n MY_ASSERT_POINT_RET(p);\n return OTHER_MACRO;\n}\nint g(int *q){ MY_ASSERT_POINT_RET(q); return 0; }\n';
const names = ["MY_ASSERT_POINT_RET", "OTHER_MACRO"];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function position(text, name) {
  const offset = text.indexOf(name); assert(offset >= 0);
  const prefix = text.slice(0, offset + 1).split("\n");
  return { line: prefix.length - 1, character: prefix.at(-1).length };
}

async function probe(label, encoding, header, headerFirst = false) {
  const root = await mkdtemp(join(tmpdir(), "c-insight-macro-encoding-"));
  let child, connection, stderr = "";
  const diagnostics = new Map(), progress = new Map();
  try {
    const headerBytes = iconv.encode(header, encoding), headerUri = pathToFileURL(join(root, "a.h")).href, sourceUri = pathToFileURL(join(root, "a.c")).href;
    await writeFile(join(root, "a.h"), headerBytes); await writeFile(join(root, "a.c"), source);
    await writeFile(join(root, "compile_commands.json"), JSON.stringify([{ directory: root, arguments: ["cc", "-c", "a.c"], file: "a.c" }]));
    child = spawn(command, ["--background-index", "--log=error", `--compile-commands-dir=${root}`], { cwd: root });
    child.stderr.on("data", data => { stderr = (stderr + data).slice(-12000); });
    connection = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
    connection.onRequest("window/workDoneProgress/create", () => null);
    connection.onNotification("$/progress", params => progress.set(String(params.token), params.value.kind));
    connection.onNotification("textDocument/publishDiagnostics", params => diagnostics.set(params.uri, params.diagnostics));
    connection.listen();
    const request = async (method, params) => {
      let timer;
      try { return await Promise.race([connection.sendRequest(method, params), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timeout: ${method}`)), 20000); })]); }
      finally { clearTimeout(timer); }
    };
    const initialized = await request("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href,
      capabilities: { window: { workDoneProgress: true }, offsetEncoding: ["utf-16"] } });
    await connection.sendNotification("initialized", {});
    const open = async (uri, text) => {
      await connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "c", version: 1, text } });
      await request("textDocument/documentSymbol", { textDocument: { uri } });
    };
    const query = (uri, text, name) => ({ textDocument: { uri }, position: position(text, name) });
    const refs = async params => (await request("textDocument/references", { ...params, context: { includeDeclaration: false } })) || [];
    if (headerFirst) await open(headerUri, header);
    await open(sourceUri, source);
    let before = [];
    const deadline = Date.now() + 10000;
    do { before = await refs(query(sourceUri, source, names[0])); if (before.length === 2) break; await delay(100); } while (Date.now() < deadline);
    assert.equal(before.length, 2, `${label}: usage references unavailable before header test; ${stderr}`);
    // Wait for the background-index progress token when supported; the requests
    // above also ensure the source AST is queryable before opening the header.
    const indexDeadline = Date.now() + 5000;
    while ([...progress.values()].some(value => value !== "end") && Date.now() < indexDeadline) await delay(50);
    const beforeSymbols = await request("textDocument/symbolInfo", query(sourceUri, source, names[0]));
    if (!headerFirst) await open(headerUri, header);
    const results = [];
    for (const name of names) {
      const definition = query(headerUri, header, name), use = query(sourceUri, source, name);
      const definitionInfo = await request("textDocument/symbolInfo", definition), usageInfo = await request("textDocument/symbolInfo", use);
      assert.equal(definitionInfo?.length, 1, `${label}: expected one macro definition identity`);
      assert.equal(usageInfo?.length, 1, `${label}: expected one macro usage identity`);
      const fromDefinition = await refs(definition), fromUse = await refs(use);
      const definitionWithDeclaration = await request("textDocument/references", { ...definition, context: { includeDeclaration: true } });
      const usageWithDeclaration = await request("textDocument/references", { ...use, context: { includeDeclaration: true } });
      const hover = await request("textDocument/hover", definition);
      if (!fromDefinition.length && definitionWithDeclaration?.length === 1) {
        assert.equal(definitionWithDeclaration[0].uri, headerUri);
        assert.deepEqual(definitionWithDeclaration[0].range.start, { line: definition.position.line, character: definition.position.character - 1 }, `${label}: declaration-only result must be the selected macro definition`);
      }
      assert.equal(fromUse.length, name === names[0] ? 2 : 1, `${label}: usage result coverage changed`);
      if (headerBytes.indexOf(Buffer.from(name)) === Buffer.byteLength(header.slice(0, header.indexOf(name)), "utf8")) {
        assert.deepEqual(fromDefinition, fromUse, `${label}: matching-byte control must return the same references`);
        assert.equal(definitionInfo?.[0]?.usr, usageInfo?.[0]?.usr, `${label}: matching-byte control must retain macro identity`);
      }
      results.push({ name, diskOffset: headerBytes.indexOf(Buffer.from(name)), utf8Offset: Buffer.byteLength(header.slice(0, header.indexOf(name)), "utf8"),
        identityMismatch: definitionInfo?.[0]?.usr !== usageInfo?.[0]?.usr,
        definition: { info: definitionInfo, references: fromDefinition.length, withDeclaration: definitionWithDeclaration?.length ?? 0, recognized: Boolean(hover) },
        usage: { info: usageInfo, references: fromUse.length, withDeclaration: usageWithDeclaration?.length ?? 0 },
        sites: fromUse.map(site => ({ file: site.uri === sourceUri ? "a.c" : "a.h", line: site.range.start.line + 1 })) });
    }
    const result = { label, encoding, order: headerFirst ? "header-first" : "source-first", diskBytes: headerBytes.length, utf8Bytes: Buffer.byteLength(header),
      offsetEncoding: initialized.offsetEncoding, progress: Object.fromEntries(progress), beforeSymbols, results,
      headerDiagnostics: (diagnostics.get(headerUri) || []).map(d => ({ code: d.code, message: d.message })) };
    console.log(JSON.stringify(result));
    const exited = once(child, "exit");
    await request("shutdown", null); await connection.sendNotification("exit", null);
    const [code] = await exited; assert.equal(code, 0, stderr);
    return result;
  } finally {
    connection?.dispose(); if (child && child.exitCode === null) child.kill();
    await rm(root, { recursive: true, force: true });
  }
}

const version = spawnSync(command, ["--version"], { encoding: "utf8" }); assert.equal(version.status, 0, version.stderr);
console.log(JSON.stringify({ engine: version.stdout.trim(), probe: "CI-REG-061", syntheticOnly: true }));
const cases = [
  ["ascii", "utf8", comments.replaceAll("作者中文注释", "ASCII author").replaceAll("中文描述", "ASCII description") + definitions + "#endif\n"],
  ["utf8-before", "utf8", comments + definitions + "#endif\n"],
  ["gb2312-before", "gb2312", comments + definitions + "#endif\n"],
  ["gbk-before", "gbk", comments + definitions + "#endif\n"],
  ["gbk-crlf", "gbk", (comments + definitions + "#endif\n").replaceAll("\n", "\r\n")],
  ["gbk-after", "gbk", definitions + comments + "#endif\n"],
  ["gbk-header-first", "gbk", comments + definitions + "#endif\n", true],
];
for (const args of cases) await probe(...args);
