import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  decodeSemanticTokens,
  highlightCppLine,
  highlightSemanticLine,
  highlightTarget,
  renderSyntaxLine,
} from "../../src/views/sourceHighlight";

describe("code preview highlighting", () => {
  it("CI-REG-020 reports semantic coloring only for spans actually painted", () => {
    const usage = { semantic: false };
    const token = { line: 0, start: 2, length: 1, type: "variable", modifiers: [] };
    highlightSemanticLine("//x", [token], undefined, usage);
    assert.equal(usage.semantic, false);
    renderSyntaxLine('" x "', [{ start: 0, end: 5, category: "string" }], 0, 0, [token], false, usage);
    assert.equal(usage.semantic, false);
    highlightSemanticLine("  x", [token], undefined, usage);
    assert.equal(usage.semantic, true);
  });
  it("CI-REG-020 distinguishes lexical details without matching comment text or decimal points", () => {
    const macro = highlightCppLine("#define PRINT(...) printf(__VA_ARGS__)");
    assert.match(macro, /syn-directive">#define/);
    assert.match(macro, /syn-macroDefinition">PRINT/);
    assert.match(macro, /syn-variadic">__VA_ARGS__/);
    const line = highlightCppLine('[[nodiscard]] static int x = p->a.b + 0.5; printf("%04d\\n", x); goto done;');
    for (const category of ["attribute", "modifier", "primitive", "escape", "format", "label"]) {
      assert(line.includes("syn-" + category), category);
    }
    assert.equal(line.match(/syn-memberAccess/g)?.length, 2);
    assert.match(highlightCppLine("done: return 0;"), /syn-label">done/);
    assert.doesNotMatch(highlightCppLine('/* goto done; */ "__VA_ARGS__ ->" // [[nodiscard]]'), /syn-/);
    assert.doesNotMatch(highlightCppLine("default: a::b(...);"), /syn-label/);
  });

  it("keeps the full string context at the highlight boundary and preserves semantic label navigation", () => {
    const html = highlightTarget('printf("%d\\n");', 8, 10);
    assert.match(html, /<mark class="target-symbol"><span class="syn-format">%d<\/span><\/mark>/);
    assert.match(html, /syn-escape/);
    const label = highlightSemanticLine("goto done;", [{line: 0, start: 5, length: 4, type: "label", modifiers: []}]);
    assert.match(label, /sem-label sem-navigable/);
  });
  it("overlays builtin roles on syntax while protecting strings, comments and the target", () => {
    const html = renderSyntaxLine('int x = "x"; // <x>', [
      {start: 0, end: 3, category: "keyword"}, {start: 4, end: 5, category: "variable"},
      {start: 8, end: 11, category: "string"}, {start: 13, end: 19, category: "comment"},
    ], 4, 5, [4, 9, 17].map(start => ({line: 0, start, length: 1, type: "parameter", modifiers: ["readonly"]})));
    assert.match(html, /syn-keyword">int/);
    assert.match(html, /<mark class="target-symbol"><span class="sem sem-parameter sem-navigable sem-mod-readonly">x<\/span><\/mark>/);
    assert.equal(html.match(/sem-parameter/g)?.length, 1);
    assert.match(html, /syn-string/);
    assert.match(html, /syn-comment/);
    assert.doesNotMatch(html, /<x>/);
  });
  it("escapes source text before rendering", () => {
    const html = highlightCppLine("if (left < right && value > 0) return;");
    assert.equal(html.includes("&lt;"), true);
    assert.equal(html.includes("&amp;&amp;"), true);
    assert.equal(html.includes("&gt;"), true);
    assert.equal(html.includes('<span class="kw">if</span>'), true);
  });

  it("does not interpret source strings or comments as HTML", () => {
    const html = highlightCppLine('const char* text = "<script>"; // <tag>');
    assert.equal(html.includes("<script>"), false);
    assert.equal(html.includes("&lt;script&gt;"), true);
    assert.equal(html.includes("&lt;tag&gt;"), true);
  });

  it("highlights only the exact target range", () => {
    const html = highlightTarget("return add(left, right);", 7, 10);
    assert.equal(
      html.includes('<mark class="target-symbol">add</mark>'),
      true,
    );
    assert.equal(html.startsWith('<span class="kw">return</span> '), true);
  });

  it("clamps invalid target ranges without emitting raw HTML", () => {
    const html = highlightTarget("value < limit", -10, 100);
    assert.equal(html.startsWith('<mark class="target-symbol">value'), true);
    assert.equal(html.includes("< limit"), false);
    assert.equal(html.includes("&lt;"), true);
  });

  it("decodes delta semantic tokens and modifier bits for the preview range", () => {
    const tokens = decodeSemanticTokens(
      new Uint32Array([
        3, 4, 5, 0, 1,
        0, 8, 3, 1, 2,
        2, 1, 4, 0, 0,
      ]),
      {
        tokenTypes: ["function", "variable"],
        tokenModifiers: ["declaration", "readonly"],
      },
      3,
      3,
    );
    assert.deepEqual(tokens.get(3), [
      {
        line: 3,
        start: 4,
        length: 5,
        type: "function",
        modifiers: ["declaration"],
      },
      {
        line: 3,
        start: 12,
        length: 3,
        type: "variable",
        modifiers: ["readonly"],
      },
    ]);
    assert.equal(tokens.has(5), false);
  });

  it("layers semantic symbol classes and target markup over lexical gaps", () => {
    const html = highlightSemanticLine(
      "const int result = add(value);",
      [
        {
          line: 0,
          start: 10,
          length: 6,
          type: "variable",
          modifiers: ["readonly"],
        },
        {
          line: 0,
          start: 19,
          length: 3,
          type: "function",
          modifiers: [],
        },
      ],
      { start: 19, end: 22 },
    );
    assert.equal(html.includes('<span class="syn-modifier">const</span>'), true);
    assert.equal(
      html.includes(
        '<span class="sem sem-variable sem-navigable sem-mod-readonly">result</span>',
      ),
      true,
    );
    assert.equal(
      html.includes(
        '<mark class="target-symbol"><span class="sem sem-function sem-navigable">add</span></mark>',
      ),
      true,
    );
  });

  it("marks symbols as navigable without marking syntax tokens", () => {
    const html = highlightSemanticLine("value + 1", [
      {
        line: 0,
        start: 0,
        length: 5,
        type: "variable",
        modifiers: [],
      },
      {
        line: 0,
        start: 6,
        length: 1,
        type: "operator",
        modifiers: [],
      },
    ]);
    assert.equal(
      html.includes("sem sem-variable sem-navigable"),
      true,
    );
    assert.equal(html.includes("sem-operator sem-navigable"), false);
  });

  it("escapes semantic token text", () => {
    const html = highlightSemanticLine("<value>", [
      {
        line: 0,
        start: 0,
        length: 7,
        type: "variable",
        modifiers: [],
      },
    ]);
    assert.equal(html.includes("<value>"), false);
    assert.equal(html.includes("&lt;value&gt;"), true);
  });

  it("resets host preformatted styling on source code rows", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    const rule = provider.match(/\.code \.line > code \{([\s\S]*?)\}/)?.[1];
    assert.ok(rule, "Code Preview source-code reset rule is missing");
    assert.match(rule, /background: transparent;/);
    assert.match(rule, /padding: 0;/);
    assert.match(rule, /border: 0;/);
    assert.match(rule, /border-radius: 0;/);
    assert.match(rule, /box-shadow: none;/);
  });

  it("replays a first wheel gesture after incremental lines arrive", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    assert.match(provider, /let pendingWheelDelta = 0;/);
    assert.match(provider, /event\.preventDefault\(\);/);
    assert.match(provider, /\{ passive: false \}/);
    assert.match(provider, /const wheelDelta = takeWheelDelta\(direction\);/);
    assert.match(provider, /codeContainer\.scrollTop \+= wheelDelta;/);
    assert.doesNotMatch(provider, /ensureScrollable/);
  });

  it("positions a buffered initial preview before revealing it", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    assert.match(provider, /incrementalLoading \? loadBatchLines : 0/);
    assert.match(provider, /\.code\.initializing \{ visibility: hidden; \}/);
    assert.match(provider, /anchor\.offsetTop - first\.offsetTop/);
    assert.match(provider, /classList\.remove\('initializing'\)/);
    assert.match(
      provider,
      /const threshold = Math\.max\(80, codeContainer\.clientHeight\);/,
    );
  });

  it("derives incremental loading direction from actual scroll movement", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    assert.match(provider, /currentScrollTop < lastScrollTop - 0\.5/);
    assert.match(provider, /currentScrollTop > lastScrollTop \+ 0\.5/);
    assert.doesNotMatch(provider, /loadAtScrollEdge\(0\)/);
  });

  it("does not rebuild an already rendered source target", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    assert.match(
      provider,
      /sameDefinitionLocation\(view\.rendered\.target, location\)/,
    );
    assert.match(provider, /\? view\.updateMetadata\(next\) : view\.render\(\)/);
    assert.match(provider, /message\.type === 'previewMetadata'/);
    assert.match(provider, /updatePreviewHeader\(message\.header\)/);
  });

  it("claims preview ownership as soon as the user scrolls or points", () => {
    const provider = readFileSync(
      "src/views/codePreviewProvider.ts",
      "utf8",
    );
    assert.match(provider, /type: 'previewInteraction'/);
    assert.match(provider, /claimInteraction\(\);\s+if \(!incrementalLoading\)/);
    assert.match(
      provider,
      /addEventListener\('pointerdown', claimInteraction\)/,
    );
    assert.match(
      provider,
      /case "previewInteraction":\s+this\.ownership\.claimInteraction\(\)/,
    );
  });
});
