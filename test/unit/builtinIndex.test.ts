import assert from "node:assert/strict";
import { before, after, describe, it } from "node:test";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { BuiltinParser } from "../../src/builtin/parser";
import { BuiltinIndex } from "../../src/builtin/index";
import { QueryGuard, QueryLimit } from "../../src/builtin/queryGuard";
import { builtinLegend, classifyTokens, TokenLines, type TokenRequest } from "../../src/builtin/semanticTokens";
import { decodeSemanticTokens } from "../../src/views/sourceHighlight";
import { packFile, unpackFile } from "../../src/builtin/codec";
import type { IndexedFile, SourcePosition } from "../../src/builtin/model";

let parser: BuiltinParser, temporary: string;
before(async () => {
  temporary = await mkdtemp(path.join(tmpdir(), "c-insight-builtin-index-"));
  await mkdir(temporary, { recursive: true });
  for (const [pkg, file] of [["web-tree-sitter", "web-tree-sitter.wasm"], ["tree-sitter-c", "tree-sitter-c.wasm"], ["tree-sitter-cpp", "tree-sitter-cpp.wasm"]]) {
    await copyFile(path.resolve("node_modules", pkg, file), path.join(temporary, file));
  }
  parser = new BuiltinParser(); await parser.initialize(temporary);
});
after(async () => { parser?.dispose(); if (temporary) await rm(temporary, { recursive: true, force: true }); });
const position = (text: string, word: string, occurrence = 0): SourcePosition => {
  const index = [...text.matchAll(new RegExp(`\\b${word}\\b`, "g"))][occurrence]?.index ?? -1;
  assert(index >= 0, `Missing ${word}`);
  const prefix = text.slice(0, index);
  return { line: prefix.split("\n").length - 1, character: index - prefix.lastIndexOf("\n") - 1 };
};
function fixture(files: Record<string, string>) {
  const index = new BuiltinIndex(), models: Record<string, IndexedFile> = {};
  for (const [file, text] of Object.entries(files)) models[file] = parser.parse(`file:///fixture/${file}`, text);
  index.replace(Object.values(models));
  const query = (method: string, file: string, word: string, occurrence = 0, extra = {}) => index.query(method, {
    textDocument: { uri: models[file].uri }, position: position(files[file], word, occurrence), ...extra,
  }) as any;
  return { index, models, query };
}

function colors(source: string, extension = "c", extra: Record<string, string> = {}) {
  const file = "tokens." + extension;
  const { index, models } = fixture({ ...extra, [file]: source });
  const { uri } = models[file];
  const lines = source.split("\n");
  const read = (request?: TokenRequest) => {
    const data = index.semanticTokens(uri, request)!;
    return [...decodeSemanticTokens(data, builtinLegend, 0, lines.length).values()].flat()
      .map(span => ({ ...span, text: lines[span.line].slice(span.start, span.start + span.length) }));
  };
  const original = read();
  index.replace(Object.values(models).map(f => unpackFile(JSON.parse(JSON.stringify(packFile(f))))));
  assert.deepEqual(read(), original, "warm snapshots must classify identically");
  return { read, index, uri, named: (name: string) => original.filter(t => t.text === name) };
}

describe("Built-in Index token identities", () => {
  it("skips only excessive token work and releases the guard on cancellation and failure", () => {
    const code = "int f(int x){ return crowded + x; }";
    const { index, models, query } = fixture({ "use.c": code,
      ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + ".h", "int crowded;"])) });
    const uri = models["use.c"].uri;
    const guard = new QueryGuard(undefined, undefined, 15);
    const data = index.semanticTokens(uri, {}, guard)!;
    assert.equal(guard.skipped, 1);
    const spans = [...decodeSemanticTokens(data, builtinLegend, 0, 1).values()].flat();
    assert.deepEqual(spans.map(t => code.slice(t.start, t.start + t.length)), ["f", "x", "x"]);
    assert.throws(() => index.guarded(new QueryGuard(undefined, undefined, 1000, 5),
      () => query("textDocument/definition", "use.c", "crowded")), QueryLimit);
    const cancelled = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(cancelled, 0, 1);
    assert.equal(index.semanticTokens(uri, { cancelled }), undefined);
    assert.equal(query("textDocument/definition", "use.c", "crowded").length, 30);
    assert.equal(index.semanticTokens(uri)!.length, 4 * 5);
  });
  it("bounds repeated member lookups without merging distinct definitions (CI-REG-073)", () => {
    const copies = Object.fromEntries(Array.from({ length: 20 }, (_, i) =>
      [`variant${i}.h`, "typedef struct Row {struct Row *next; int data;} Row;"]));
    const source = "int check(Row *p){return p->next->next->next->next->next->data;}";
    const { index, models, query } = fixture({ ...copies, "use.c": source });
    // Fail before an accidental Cartesian expansion exhausts the test host.
    const internal = index as any, members = internal.members.bind(index);
    let calls = 0;
    internal.members = (...args: unknown[]) => {
      assert(++calls <= 100, "repeatedly expanded the same receiver type");
      return members(...args);
    };
    const uri = models["use.c"].uri;
    const tokens = index.semanticTokens(uri)!;
    assert.equal(tokens.at(-2), builtinLegend.tokenTypes.indexOf("property"));
    const definitions = query("textDocument/definition", "use.c", "data");
    assert.equal(definitions.length, 20);
    assert.equal(new Set(definitions.map((d: any) => d.uri)).size, 20);
    assert.equal(query("textDocument/references", "variant0.h", "data").length, 1);
    index.replace(Object.values(models).map(f => unpackFile(packFile(f))));
    assert.deepEqual(index.semanticTokens(uri), tokens);
  });
  it("visits repeated aliases and cycles once and preserves different target types", () => {
    const copies = Object.fromEntries(Array.from({ length: 6 }, (_, i) =>
      [`alias${i}.h`, "typedef Mid Table; typedef Base Mid; typedef Table Mid;"]));
    const { index, query } = fixture({ ...copies, "a.h": "struct Base { int x; };",
      "b.h": "typedef Other Table; struct Other { int x; };", "use.c": "int f(Table *p){return p->x;}" });
    const internal = index as any, named = internal.symbolsNamed.bind(index);
    let count = 0;
    internal.symbolsNamed = (name: string) => { assert(++count < 80, "alias loop"); return named(name); };
    assert.equal(query("textDocument/definition", "use.c", "x").length, 2);
  });
  it("resolves only the visible range and cooperatively stops long passes", () => {
    const { models } = fixture({ "long.c": "int f(int x) {\n" + "x++;\n".repeat(2000) + "return x; }" });
    let count = 0;
    const cancelled = new Int32Array(new SharedArrayBuffer(4));
    const resolve = () => { if (++count === 50) Atomics.store(cancelled, 0, 1); return []; };
    classifyTokens(models["long.c"], { range: { start: { line: 1700, character: 0 },
      end: { line: 1710, character: 1 } } }, resolve, () => []);
    assert.equal(count, 11);
    assert.equal(classifyTokens(models["long.c"], { cancelled }, resolve, () => []), undefined);
    assert(count >= 50 && count < 180);
  });
  it("distinguishes tags from their C aliases and recognizes out-of-class definitions", () => {
    const c = colors("typedef struct F {int x;} F; int f(F *x, struct F *y) { return x->x + y->x; }");
    assert.deepEqual(c.named("F").map(t => t.type), ["struct", "type", "type", "struct"]);
    const cpp = colors("struct S { static int get(); }; int S::get() { return 1; } int run() { return S::get(); }", "cpp");
    assert.deepEqual(cpp.named("get").map(t => t.type), ["method", "method", "method"]);
    assert(cpp.named("get").every(t => t.modifiers.includes("static")));
  });
  it("uses the same UTF-16 ranges from the cached stream and the live index", () => {
    const { index, uri } = colors("int a, b, c;\n\nint sum() { return a + b + c; }\n");
    const tokens = new TokenLines(index.semanticTokens(uri)!);
    for (const line of [0, 1, 2, 3]) for (const character of [0, 4, 8, 20, 40]) {
      for (const end of [{ line, character: character + 9 }, { line: 4, character: 0 }]) {
        const range = { start: { line, character }, end };
        assert.deepEqual(tokens.slice(range), index.semanticTokens(uri, { range }));
      }
    }
  });
  for (const lang of ["c", "cpp"]) {
    it("separates pointer roles, indirect calls and write targets in " + lang, () => {
      const { named } = colors(`struct Hooks { Handler run; int n; };
        int *direct(int n) { return 0; }
        int run(int (*cb)(int arg), struct Hooks *s, int *p, int arg) {
          Handler next = cb; next = s->run;
          s->n += arg; ++arg; (arg)--; *p = arg; p[arg] = 1;
          direct(arg); return (*cb)(arg) + next(arg) + s->run(arg) + cb(arg);
        }`, lang, { "decl.h": "typedef int (*Callback)(int); typedef Callback Handler;" });
      const marked = (name: string, flag: string) => named(name).filter(t => t.modifiers.includes(flag));
      assert.deepEqual(marked("cb", "indirectCall").map(t => t.type), ["parameter", "parameter"]);
      assert.deepEqual(marked("next", "indirectCall").map(t => t.type), ["variable"]);
      assert.deepEqual(marked("run", "indirectCall").map(t => t.type), ["property"]);
      assert.equal(marked("direct", "functionPointer").length, 0);
      assert.equal(marked("next", "functionPointer").length, 3);
      assert.equal(marked("next", "modification").length, 1);
      assert.equal(marked("arg", "modification").length, 2);
      assert.equal(marked("n", "modification").length, 1);
      for (const base of ["p", "s"]) assert.equal(marked(base, "modification").length, 0);
      assert(named("arg").every(t => t.type === "parameter"));
    });
  }
  it("limits callback prototype names to their own signature and supports C++ using", () => {
    const { named } = colors("using Fn = int (*)(int); int arg; int f(int (*cb)(int arg), Fn g) { return g(arg); }", "cpp");
    assert.deepEqual(named("arg").map(t => t.type), ["variable", "parameter", "variable"]);
    assert(named("g")[1].modifiers.includes("indirectCall"));
  });
  for (const lang of ["c", "cpp"]) {
    it("identifies qualifiers and macro parameters without confusing pointee const in " + lang, () => {
      const { named } = colors(`#define READ(p) ((p)->x + (p)->x)
        static int global; struct Item { int x; };
        void test(const struct Item *p, int x) {
          static int n; const int width = 0, *ptr = &width;
          const int *const fixed = &width; int *const *outer;
          n = READ(p) + global + p[0].x + get()[0].x + x + *fixed;
        }`, lang);
      for (const word of ["width", "fixed"]) assert(named(word).every(t => t.modifiers.includes("readonly")));
      for (const word of ["p", "ptr", "outer"]) assert(named(word).every(t => !t.modifiers.includes("readonly")));
      for (const word of ["global", "n"]) assert(named(word).every(t => t.modifiers.includes("static")));
      assert.equal(named("p").length, 6);
      assert(named("p").every(t => t.type === "parameter"));
      assert.deepEqual(named("READ").map(t => t.type), ["macro", "macro"]);
      assert.deepEqual(named("x").map(t => t.type), ["property", "property", "property", "parameter", "property", "property", "parameter"]);
    });
  }
  it("recognizes C++ reference parameters and their local aliases", () => {
    const { named } = colors("int f(const int &input) { const int &r = input; return r; }", "cpp");
    assert.deepEqual(named("input").map(t => t.type), ["parameter", "parameter"]);
    assert.deepEqual(named("r").map(t => t.type), ["variable", "variable"]);
    assert(named("input").every(t => t.modifiers.includes("readonly")));
  });
  for (const language of ["c", "cpp"]) {
    it("separates parameter and local scopes in " + language, () => {
      const sample = "int n;\nint f(int n);\nint f(int n) {\n  int x = n; { int n = x; x = n; }\n  /* 中文😀 */ return x + n;\n}";
      const { named, read, index, uri } = colors(sample, language);
      assert.deepEqual(named("n").map(t => t.type), ["variable", "parameter", "parameter", "parameter", "variable", "variable", "parameter"]);
      assert(named("n")[0].modifiers.includes("globalScope"));
      assert.deepEqual(named("f").map(t => t.modifiers.includes("definition")), [false, true]);
      const range = { start: position(sample, "n", 6), end: { line: 5, character: 0 } };
      assert.deepEqual(read({ range }), named("n").slice(-1));
      assert.equal(index.semanticTokens(uri, { cancelled: Int32Array.of(1) }), undefined);
    });
  }
  it("retains types, namespace, enum values and methods without inventing an ambiguous identity", () => {
    const source = "namespace api { enum E { OK }; struct S { int id; int get() { return id; } }; }\nint read() { return unknown; }";
    const { named } = colors(source, "cpp", {"a.h":"int unknown;", "b.h":"void unknown();"});
    assert.deepEqual(["api", "E", "OK", "S", "id", "get"].map(n => named(n)[0].type),
      ["namespace", "enum", "enumMember", "struct", "property", "method"]);
    assert.deepEqual(named("unknown"), []);
  });
});

function suggestions(source: string, extra: Record<string, string> = {}, path = "input.c") {
  const offset = source.indexOf("|");
  const { index, models } = fixture({ ...extra, [path]: source.replace("|", "") });
  const file = models[path];
  const context = parser.completionContext(file, offset);
  const read = () => context ? index.complete(file, context) : { items: [], incomplete: false };
  return { read, index, names: () => read().items.map(item => item.name) };
}

describe("Built-in Index standalone source index", () => {
  it("keeps posting zero and all call sites across single, repeated and removed uses (CI-REG-073)", () => {
    const single = "void run(void) { ping(); }";
    const repeated = "void run(void) { ping(); ping(); ping(); }";
    const { index, models, query } = fixture({
      "api.c": "void ping(void) {}", "other.c": "void other(void) { ping(); }", "run.c": single,
    });
    const uri = models["run.c"].uri;
    const root = query("textDocument/prepareCallHierarchy", "api.c", "ping")[0];
    const check = (count: number) => {
      const refs = query("textDocument/references", "api.c", "ping");
      assert.equal(refs.length, count + 1);
      const local = refs.filter((r: { uri: string }) => r.uri === uri);
      assert.equal(local.length, count);
      const calls = index.query("callHierarchy/incomingCalls", { item: root }) as any[];
      const sites = calls.find(c => c.from.uri === uri)?.fromRanges ?? [];
      assert.deepEqual(sites, local.map((r: { range: unknown }) => r.range));
      assert.equal(calls.length, count ? 2 : 1);
      if (count) {
        assert.equal(query("textDocument/documentHighlight", "run.c", "ping").length, count);
        assert.deepEqual(index["occurrences"].get("ping")?.get(index.files.get(uri)!), count === 1 ? 0 : [0, 1, 2]);
      }
    };
    check(1);
    index.update(parser.parse(uri, repeated));
    check(3);
    index.update(unpackFile(packFile(models["run.c"])));
    check(1);
    index.remove(uri);
    check(0);
    index.remove(models["other.c"].uri);
    assert(!index["occurrences"].has("ping"));
  });

  it("includes function references but does not follow an indirect call or a shadowing variable", () => {
    const source = [
      "void target(void){} void install(void (*f)(void)); struct T { void (*fn)(void); };",
      "void run(void){ void (*cb)(void) = target; cb = &target; cb();",
      "struct T t = {.fn = target}; install(target); target();",
      "{int target=0; int v=target;} /* target */ }",
    ].join("\n");
    const { query, index } = fixture({ "a.c": source });
    const [item] = query("textDocument/prepareCallHierarchy", "a.c", "run");
    const calls = index.query("callHierarchy/outgoingCalls", { item }) as any[];
    assert.deepEqual(calls.map(call => call.to.name), ["target", "install"]);
    assert.deepEqual(calls[0].fromRanges.map((r: any) => r.start),
      [1, 2, 3, 4, 5].map(n => position(source, "target", n)));
  });
  for (const file of ["a.c", "a.cpp"]) it(`binds designated fields by type across snapshots in ${file}`, () => {
    const source = [
      "typedef struct {int fn;} Ops; struct Other {int fn;};",
      "typedef struct {Ops table[2];} Outer;",
      "Outer g[] = {[0] = {.table = {{.fn = 1}}}};",
      "void run(int fn){ Outer a = {.table[1].fn = fn}; Ops b = (Ops){.fn = 2};",
      "Unknown c = {.fn = 3}; }",
    ].join("\n");
    const { index, models, query } = fixture({ [file]: source });
    for (const model of [models[file], unpackFile(packFile(models[file]))]) {
      index.replace([model]);
      const definitions = (n: number) => query("textDocument/definition", file, "fn", n).map((d: any) => d.range.start);
      for (const n of [2, 4, 6]) assert.deepEqual(definitions(n), [position(source, "fn")]);
      assert.deepEqual(definitions(5), [position(source, "fn", 3)]);
      assert.deepEqual(definitions(7), []);
      const [item] = query("textDocument/prepareCallHierarchy", file, "fn");
      const callers = index.query("callHierarchy/incomingCalls", { item }) as any[];
      assert.deepEqual(callers.map(c => [c.from.name, c.fromRanges.length]), [["g", 1], ["run", 2]]);
    }
  });
  it("attributes local initializers to their function and keeps global tables separate", () => {
    const source = "int f(void){return 1;} int (*g)(void)=f; void run(int p){static int (*s)(void)=&f; int x=f()+p; int y=x;}";
    const { query, index } = fixture({ "a.c": source });
    const root = (name: string) => query("textDocument/prepareCallHierarchy", "a.c", name)[0];
    const incoming = (name: string) => index.query("callHierarchy/incomingCalls", { item: root(name) }) as any[];
    for (const name of ["p", "x", "s", "y"]) assert.equal(root(name).data.builtinLocalOwner.name, "run");
    assert.deepEqual(incoming("y"), []);
    assert.deepEqual(incoming("f").map(c => [c.from.name, c.fromRanges.length]), [["g", 1], ["run", 2]]);
    for (const name of ["p", "x"]) assert.equal(incoming(name)[0].from.name, "run");
  });
  it("ranks visible locals before file and project completions and updates only active names", () => {
    const extra = { "lib.h": "int preFunc(int);\n#define PRE_FLAG 2\ntypedef int preAlias; enum preColor { preRed };",
      "lib.c": "int preFunc(int x){return x;} static int prePrivate; int preProject;" };
    const { names, index, read } = suggestions("int preFile, preVar; void f(int preArg){ {int preGone;} char preVar; pre|; int preFuture; }", extra);
    assert.deepEqual(names().slice(0, 3), ["preVar", "preArg", "preFile"]);
    assert.equal(read().items[0].signature, "char preVar;");
    assert.deepEqual(names().slice(3).sort(), ["PRE_FLAG", "preAlias", "preColor", "preFunc", "preProject", "preRed"]);
    index.remove("file:///fixture/lib.c");
    assert(!names().includes("preProject"));
    index.update(parser.parse("file:///fixture/lib.h", "int preNew;"));
    assert.deepEqual(names(), ["preVar", "preArg", "preFile", "preNew"]);
  });
  it("respects literals, comments, overloads, keywords and the completion limit", () => {
    for (const text of ['"re|"', "/* re| */", "// re|", "'r|'"]) assert.deepEqual(suggestions(text).names(), []);
    assert(suggestions("void f(){ret|;}").names().includes("return"));
    assert(suggestions("void f(){ |;}", { "lib.h": "int public_api(void);" }).names().includes("public_api"));
    const calls = suggestions("void find(int); void find(double); void f(){fin|;}", {}, "input.cpp");
    assert.deepEqual(calls.names(), ["find", "find", "final"]);
    const many = suggestions("void f(){abc|;}", { "many.h": Array.from({ length: 220 }, (_, i) => `int abc${i};`).join("\n") });
    assert.equal(many.names().length, 200);
    assert(many.read().incomplete);
  });
  for (const lang of ["c", "cpp"]) it("resolves unfinished pointer, indexed and chained receivers in " + lang, () => {
    const extra = { "types.h": "typedef struct { int field, other; } Item; typedef Item Alias; typedef struct { Alias items[3]; } Table;" };
    const complete = (expr: string) => suggestions(`void f(Item *p, Table *t, int i){ Item obj; ${expr}; }`, extra, "input." + lang).names();
    for (const expr of ["p->|", "obj.|", "(*p).|", "p[i].|", "t->items[i].|", "t->items[i].fi|"]) {
      assert.deepEqual(complete(expr), expr.endsWith("fi|") ? ["field"] : ["field", "other"], expr);
    }
    for (const expr of ["unknown.|", "get()->|", "p->unknown.|", "1.|"]) assert.deepEqual(complete(expr), [], expr);
  });
  it("completes C++ names only in their requested namespace or type", () => {
    const extra = { "types.hpp": "namespace ns { int task(); class Type { public: int data; void run(); }; }" };
    const complete = (expr: string) => suggestions(`void f(){ ${expr}; }`, extra, "input.cpp").names();
    assert.deepEqual(complete("ns::|").sort(), ["Type", "task"]);
    assert.deepEqual(complete("ns::Type::|"), ["data", "run"]);
    assert.deepEqual(complete("Other::|"), []);
    assert(!complete("ta|").includes("task"));
  });
  it("shares each file's ordered symbol list without conflating same-name parameters (CI-REG-073)", () => {
    const code = "int one(int x){return x;}\nint two(int x){return x + 2;}\nint three(int x){return x + 3;}";
    const { index, models, query } = fixture({ "names.c": code, "global.c": "int x;" });
    const { uri } = models["names.c"];
    const check = (count: number) => {
      const local = index["fileNames"].get(uri)!.get("x")!;
      assert.equal(local, index["names"].get("x")!.get(uri));
      assert.deepEqual(local.map(symbol => symbol.selectionRange.start.line), Array.from({ length: count }, (_, i) => i));
      for (let i = 0; i < count; i++) {
        const defs = query("textDocument/definition", "names.c", "x", 2 * i + 1);
        assert.deepEqual(defs, [{ uri, range: local[i].selectionRange }]);
      }
    };
    check(3);
    const tokens = index.semanticTokens(uri);
    index.update(parser.parse(uri, code.split("\n")[0]));
    check(1);
    index.replace(Object.values(models).map(file => unpackFile(packFile(file))));
    check(3);
    assert.deepEqual(index.semanticTokens(uri), tokens);
    index.remove(uri);
    assert.equal(index["names"].get("x")!.size, 1);
  });

  it("highlights only the selected binding without visiting another file's postings", () => {
    const { models, query } = fixture({
      "a.c": "int a(int n){return n+1;}\nint b(int n){return n+2;}",
      "b.c": "int c(int n){return n;}",
    });
    Object.defineProperty(models["b.c"], "occurrences", { get() { throw Error("visited another file"); } });
    for (const n of [0, 1]) {
      const hits = query("textDocument/documentHighlight", "a.c", "n", n * 2 + 1);
      assert.equal(hits.length, 2);
      for (const hit of hits) { assert.equal(hit.range.start.line, n); assert.equal(hit.kind, 1); }
    }
  });
  it("keeps the manual preview fixture's platform definitions separate from private names", async () => {
    const dir = path.resolve("test/fixtures/definition-candidates");
    const { query, models } = fixture({
      "main.c": await readFile(path.join(dir, "main.c"), "utf8"),
      "private.c": await readFile(path.join(dir, "private.c"), "utf8"),
    });
    const locations = (method: string, occurrence: number) =>
      query(method, "main.c", "board_init", occurrence).map(
        (result: { uri: string; range: { start: SourcePosition } }) => [result.uri, result.range.start.line + 1],
      );
    const main = models["main.c"].uri;
    assert.deepEqual(locations("textDocument/definition", 3), [[main, 4], [main, 6]]);
    assert.deepEqual(locations("textDocument/definition", 1), [[main, 4]]);
    const declarations = locations("textDocument/declaration", 3);
    assert(declarations.length > 0);
    for (const declaration of declarations) assert.deepEqual(declaration, [main, 1]);
    assert.equal(query("textDocument/definition", "private.c", "board_init")[0].uri, models["private.c"].uri);
  });

  it("binds a cross-file declaration to its definition and preserves each real call site", () => {
    const files = { "api.h": "int report(int value);\n", "api.c": "int report(int value) { return value; }\n", "main.c": '#include "api.h"\nint main(void) { report(1); report(2); return 0; }\n' };
    const { models, query, index } = fixture(files);
    const definitions = query("textDocument/definition", "main.c", "report");
    assert.equal(definitions.length, 1); assert.equal(definitions[0].uri, models["api.c"].uri);
    const declarations = query("textDocument/declaration", "main.c", "report");
    assert.equal(declarations.length, 1); assert.equal(declarations[0].uri, models["api.h"].uri);
    const root = query("textDocument/prepareCallHierarchy", "main.c", "report")[0];
    const incoming = index.query("callHierarchy/incomingCalls", { item: root }) as any[];
    assert.equal(incoming.length, 1); assert.equal(incoming[0].from.name, "main");
    assert.equal(incoming[0].fromRanges.length, 2); assert.notDeepEqual(incoming[0].fromRanges[0], incoming[0].fromRanges[1]);
    const main = query("textDocument/prepareCallHierarchy", "main.c", "main")[0];
    const outgoing = index.query("callHierarchy/outgoingCalls", { item: main }) as any[];
    assert.equal(outgoing[0].to.name, "report"); assert.deepEqual(outgoing[0].fromRanges, incoming[0].fromRanges);
  });

  it("does not merge independent static functions across files", () => {
    const text = "static void helper(void) {}\nvoid run(void) { helper(); }\n";
    const { query, models } = fixture({ "static-a.c": text, "static-b.c": text });
    const refs = query("textDocument/references", "static-a.c", "helper", 0, { context: { includeDeclaration: false } });
    assert.equal(refs.length, 1); assert.equal(refs[0].uri, models["static-a.c"].uri);
  });

  it("resolves nested local scopes and parameters instead of matching every spelling", () => {
    const text = "int value;\nint scope(int argument) {\n int value = argument;\n { int value = 2; value++; }\n return value + argument;\n}\n";
    const { query } = fixture({ "scope.c": text });
    assert.equal(query("textDocument/definition", "scope.c", "value", 3)[0].range.start.line, 3);
    assert.equal(query("textDocument/definition", "scope.c", "value", 4)[0].range.start.line, 2);
    assert.equal(query("textDocument/references", "scope.c", "argument", 0).length, 2);
  });

  it("binds distinct member types and a simple nested pointer access chain", () => {
    const text = "struct A { int id; };\nstruct B { int id; };\nstruct Wrapper { struct A *child; };\nvoid run(struct A a, struct B b, struct Wrapper *w) {\n a.id = 1; b.id = 2; w->child->id = 3;\n}\n";
    const { query } = fixture({ "members.c": text });
    const refs = query("textDocument/references", "members.c", "id", 0);
    assert.equal(refs.length, 2);
    assert.equal(query("textDocument/definition", "members.c", "id", 3)[0].range.start.line, 1);
    assert.equal(query("textDocument/definition", "members.c", "id", 4)[0].range.start.line, 0);
  });

  for (const language of ["c", "cpp"]) {
    it(`binds subscripted fields separately from parameters and other owners in ${language} (CI-REG-063)`, () => {
      const header = `typedef int (*Callback)(void *);
typedef struct { int id; Callback callback; } Entry;
typedef struct { Entry entries[4]; } Controller;
typedef struct { int id; Callback callback; } Other;`;
      const source = `#include "types.h"
static Controller ctrl;
void fill(int i, int id, Callback fn) {
  Entry *p = ctrl.entries;
  if (p[i].id < 0) {
    p[i].callback = fn;
    p[i].id = id;
  }
}
int lookup(int i) { return ctrl.entries[i].id + (ctrl.entries[i].callback != 0); }
int other(Other *p, int i) { return p[i].id; }`;
      const file = "use." + language;
      const { index, models, query } = fixture({ "types.h": header, [file]: source });
      const locations = (method: string, target: string, name: string, occurrence: number) =>
        query("textDocument/" + method, target, name, occurrence).map((loc: { uri: string; range: { start: SourcePosition } }) => [loc.uri, loc.range.start]);
      const uses = (name: string, ...ordinals: number[]) => ordinals.map(n => [models[file].uri, position(source, name, n)]);
      for (const [name, ordinals] of [["id", [1, 2, 4]], ["callback", [0, 1]]] as const) {
        for (const n of ordinals) {
          assert.deepEqual(locations("definition", file, name, n), [[models["types.h"].uri, position(header, name)]]);
          assert.deepEqual(locations("references", file, name, n), uses(name, ...ordinals));
        }
        assert.deepEqual(locations("references", "types.h", name, 0), uses(name, ...ordinals));
      }
      assert.deepEqual(locations("references", file, "id", 0), uses("id", 3));
      assert.deepEqual(locations("definition", file, "id", 3), uses("id", 0));
      assert.deepEqual(locations("references", "types.h", "id", 1), uses("id", 5));
      assert.deepEqual(locations("references", file, "i", 0), uses("i", 1, 2, 3));
      index.replace(Object.values(models).map(model => unpackFile(packFile(model))));
      assert.deepEqual(locations("references", file, "id", 4), uses("id", 1, 2, 4));
    });
  }

  it("follows the base of nested subscripts, not the index expression", () => {
    const text = `struct Entry { int id; };
struct Group { struct Entry items[2][2]; };
struct Index { int id; };
int lookup(struct Group *groups, struct Index idx) {
  return (groups[idx.id].items[0][1]).id + groups->items[1][0].id;
}`;
    const { query } = fixture({ "nested.c": text });
    for (const n of [3, 4]) {
      assert.deepEqual(query("textDocument/definition", "nested.c", "id", n)[0]?.range.start, position(text, "id", 0));
    }
    assert.deepEqual(query("textDocument/definition", "nested.c", "id", 2)[0]?.range.start, position(text, "id", 1));
  });

  it("keeps source macro identity and includes conditional spelling references without expanding calls", () => {
    const text = "void target(void) {}\n#define FLAG 1\n#define ALIAS target\n#define WRAP(x) target()\n#if FLAG\nvoid first(void) { ALIAS(); WRAP(1); }\n#else\nvoid second(void) { ALIAS(); }\n#endif\n";
    const { query, models } = fixture({ "macros.c": text });
    assert.deepEqual(models["macros.c"].symbols.filter(symbol => symbol.kind === 14).map(symbol => symbol.name), ["FLAG", "ALIAS", "WRAP"]);
    assert.equal(query("textDocument/definition", "macros.c", "ALIAS", 1)[0].range.start.line, 2);
    assert.equal(query("textDocument/references", "macros.c", "ALIAS").length, 2);
    assert.equal(query("textDocument/references", "macros.c", "FLAG").length, 1);
    assert.match(query("textDocument/hover", "macros.c", "ALIAS").contents.value, /#define ALIAS target/);
    assert(models["macros.c"].symbols.some(symbol => symbol.name === "first"));
    assert(models["macros.c"].symbols.some(symbol => symbol.name === "second"));
  });

  it("prioritizes direct function-like macro invocations over local variables without stealing bare variable references", () => {
    const text = "void sink(int value);\n#define TRACE(x) sink(x)\nvoid a(void) { TRACE(1); }\nvoid b(void) { int TRACE = 0; TRACE(2); TRACE++; }\n";
    const { index, models, query } = fixture({ "macro-shadow.c": text });
    for (const use of [1, 3]) {
      assert.deepEqual(query("textDocument/definition", "macro-shadow.c", "TRACE", use), [{ uri: models["macro-shadow.c"].uri, range: {
        start: position(text, "TRACE", 0), end: { ...position(text, "TRACE", 0), character: position(text, "TRACE", 0).character + 5 },
      } }]);
      assert.match(query("textDocument/hover", "macro-shadow.c", "TRACE", use).contents.value, /#define TRACE\(x\)/);
      assert.equal(query("textDocument/prepareCallHierarchy", "macro-shadow.c", "TRACE", use)[0].kind, 14);
    }
    const references = query("textDocument/references", "macro-shadow.c", "TRACE");
    assert.deepEqual(references.map((entry: any) => entry.range.start), [position(text, "TRACE", 1), position(text, "TRACE", 3)]);
    assert.equal(query("textDocument/references", "macro-shadow.c", "TRACE", 0, { context: { includeDeclaration: true } }).length, 3);
    const macro = query("textDocument/prepareCallHierarchy", "macro-shadow.c", "TRACE")[0];
    const callers = index.query("callHierarchy/incomingCalls", { item: macro }) as any[];
    assert.deepEqual(callers.map(call => call.from.name), ["a", "b"]);
    assert.deepEqual(callers.map(call => call.fromRanges[0].start), references.map((entry: any) => entry.range.start));
    const b = query("textDocument/prepareCallHierarchy", "macro-shadow.c", "b")[0];
    const callees = index.query("callHierarchy/outgoingCalls", { item: b }) as any[];
    assert.deepEqual(callees.map(call => [call.to.name, call.to.kind]), [["TRACE", 14]]);
    assert.deepEqual(query("textDocument/definition", "macro-shadow.c", "TRACE", 4)[0].range.start, position(text, "TRACE", 2));
    assert.deepEqual(query("textDocument/references", "macro-shadow.c", "TRACE", 2).map((entry: any) => entry.range.start), [position(text, "TRACE", 4)]);
  });

  it("retains macro priority after a cross-file compact snapshot restore and leaves macro parameters lexical", () => {
    const header = "#define TRACE(x) sink(x)\n#define EMPTY() sink(0)\n#define MANY(...) sink(__VA_ARGS__)\n#define APPLY(TRACE) TRACE(9)\n";
    const text = '#include "macros.h"\nvoid run(int TRACE, int EMPTY, int MANY) { TRACE /* gap */ (1); EMPTY(); MANY(2); TRACE++; }\n';
    const { index, models, query } = fixture({ "macros.h": header, "macro-user.c": text });
    index.replace(Object.values(models).map(file => unpackFile(JSON.parse(JSON.stringify(packFile(file))))));
    for (const name of ["TRACE", "EMPTY", "MANY"]) {
      const definition = query("textDocument/definition", "macro-user.c", name, 1)[0];
      assert.equal(definition.uri, models["macros.h"].uri);
      const refs = query("textDocument/references", "macros.h", name);
      assert.equal(refs.length, 1); assert.equal(refs[0].uri, models["macro-user.c"].uri);
    }
    assert.equal(query("textDocument/definition", "macro-user.c", "TRACE", 2)[0].uri, models["macro-user.c"].uri);
    assert.deepEqual(query("textDocument/definition", "macros.h", "TRACE", 2)[0].range.start, position(header, "TRACE", 1));
    assert.equal(query("textDocument/references", "macros.h", "TRACE", 1).length, 1, "A macro parameter keeps its replacement-text references");
    index.remove(models["macros.h"].uri);
    assert.equal(query("textDocument/definition", "macro-user.c", "TRACE", 1)[0].uri, models["macro-user.c"].uri, "Removing the macro invalidates cached invocation bindings");
  });

  it("recognizes function-like macro priority with C++ scopes and clears it when the definition changes", () => {
    const text = "#define TRACE(x) sink(x)\nnamespace N { void run(int TRACE) { TRACE(1); } }\n";
    const { index, models, query } = fixture({ "macro-shadow.cpp": text });
    assert.equal(query("textDocument/definition", "macro-shadow.cpp", "TRACE", 2)[0].range.start.line, 0);
    index.update(parser.parse(models["macro-shadow.cpp"].uri, text.replace("#define TRACE(x) sink(x)", "#define TRACE (sink)")));
    assert.equal(query("textDocument/definition", "macro-shadow.cpp", "TRACE", 2)[0].range.start.line, 1,
      "Object-like definitions must not inherit function-like invocation priority");
  });

  it("does not treat parenthesized function pointers or plain variables as macro invocations", () => {
    const text = "#define TRACE(x) sink(x)\nvoid run(void (*TRACE)(int)) { (TRACE)(1); int value = 0; value++; }\n";
    const { query } = fixture({ "macro-pointer.c": text });
    assert.deepEqual(query("textDocument/definition", "macro-pointer.c", "TRACE", 2)[0].range.start, position(text, "TRACE", 1));
    assert.equal(query("textDocument/references", "macro-pointer.c", "TRACE", 0).length, 0);
    assert.equal(query("textDocument/references", "macro-pointer.c", "value", 0).length, 1);
  });

  it("uses UTF-16 columns for Chinese and supplementary characters", () => {
    const text = "void target(void) {}\nvoid run(void) { /*中文😀*/ target(); }\n";
    const { query } = fixture({ "unicode.c": text });
    const refs = query("textDocument/references", "unicode.c", "target");
    assert.equal(refs.length, 1); assert.deepEqual(refs[0].range.start, position(text, "target", 1));
  });

  it("resolves anonymous typedef members and does not bind macro parameters to globals", () => {
    const text = "typedef struct { int field; } Value;\nint arg;\n#define ID(arg) arg\nvoid run(Value value) { value.field = ID(1); }\n";
    const { query } = fixture({ "typedef.c": text });
    assert.equal(query("textDocument/definition", "typedef.c", "field", 1)[0].range.start.line, 0);
    assert.equal(query("textDocument/references", "typedef.c", "arg", 0).length, 0);
  });

  it("indexes C++ namespaces and class members without claiming overload resolution", () => {
    const text = "namespace N {\nclass C { public: int value; int method() { return value; } };\n}\n";
    const { query } = fixture({ "types.cpp": text });
    const outline = query("textDocument/documentSymbol", "types.cpp", "namespace");
    assert.equal(outline[0].name, "N"); assert.equal(outline[0].children[0].name, "C");
    assert(outline[0].children[0].children.some((symbol: any) => symbol.name === "method"));
    assert.equal(query("textDocument/definition", "types.cpp", "value", 1)[0].range.start.character, text.split("\n")[1].indexOf("value"));
  });

  it("updates and removes file contributions without retaining stale reference positions", () => {
    const first = "int old_name;\nvoid run(void) { old_name++; }\n";
    const { index, models } = fixture({ "change.c": first });
    index.update(parser.parse(models["change.c"].uri, first.replaceAll("old_name", "new_name")));
    assert.deepEqual(index.query("workspace/symbol", { query: "old_name" }), []);
    assert.equal((index.query("workspace/symbol", { query: "new_name" }) as any[]).length, 1);
    index.remove(models["change.c"].uri); assert.deepEqual(index.query("workspace/symbol", { query: "" }), []);
  });

  it("maintains exact aggregate statistics while replacing only one file contribution", () => {
    const { index, models } = fixture({ "a.c": "int value;\n", "b.c": "void run(void) { value++; }\n" });
    const expected = () => ({ files: index.files.size, symbols: [...index.files.values()].reduce((sum, file) => sum + file.symbols.length, 0),
      occurrences: [...index.files.values()].reduce((sum, file) => sum + file.occurrences.length, 0), parseErrorFiles: [...index.files.values()].filter(file => file.errors).length });
    assert.deepEqual(index.statistics, expected());
    index.update(parser.parse(models["a.c"].uri, "int replaced;\nvoid changed(void) { replaced++; }\n"));
    assert.deepEqual(index.statistics, expected());
    assert.equal((index.query("workspace/symbol", { query: "value" }) as any[]).length, 0);
    index.remove(models["b.c"].uri); assert.deepEqual(index.statistics, expected());
    index.replace([]); assert.deepEqual(index.statistics, { files: 0, symbols: 0, occurrences: 0, parseErrorFiles: 0 });
  });

  it("retains callback/address references with their actual source owner", () => {
    const text = "void callback(void) {}\nvoid (*registration)(void) = callback;\n";
    const { query, index } = fixture({ "callback.c": text });
    const root = query("textDocument/prepareCallHierarchy", "callback.c", "callback")[0];
    const incoming = index.query("callHierarchy/incomingCalls", { item: root }) as any[];
    assert.equal(incoming[0].from.name, "registration"); assert.equal(incoming[0].fromRanges[0].start.line, 1);
  });

  it("round-trips compact snapshots without changing identities or UTF-16 ranges", () => {
    const file = parser.parse("file:///fixture/codec.c", "struct A { int id; };\nvoid run(struct A a) { /*中文😀*/ a.id++; }\n");
    const restored = unpackFile(JSON.parse(JSON.stringify(packFile(file))));
    assert.deepEqual(JSON.parse(JSON.stringify(restored)), JSON.parse(JSON.stringify(file)));
    assert(Buffer.byteLength(JSON.stringify(packFile(file))) < Buffer.byteLength(JSON.stringify(file)));
    assert.throws(() => unpackFile({} as any), /Invalid/);
  });

  it("traverses deeply nested expression trees without using the JavaScript call stack", () => {
    const file = parser.parse("file:///fixture/deep.c", `int value;\nint deep(void) { return ${Array(10000).fill("value").join(" + ")}; }\n`);
    assert.equal(file.errors, 0); assert.equal(file.occurrences.filter(occurrence => occurrence.name === "value").length, 10000);
  });
});
