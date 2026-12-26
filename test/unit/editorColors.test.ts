import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parse } from "jsonc-parser";
import * as onig from "vscode-oniguruma";
import { Registry, parseRawGrammar, INITIAL } from "vscode-textmate";
import { previewPalette, PREVIEW_TOKEN_TYPES } from "../../src/views/previewColors";
import { editorColorRules, rulePrefix } from "../../src/configuration/editorColorRules";
import { editColorSettings, managedSemanticCount, shadowedUserRules, syncSetting, syntaxKey } from "../../src/configuration/editorColorSettings";

const palette = (name: string, colors = {}) => editorColorRules(previewPalette(name, colors));
const semanticKey = "editor.semanticTokenColorCustomizations";
const fixed = palette("source-dark");

describe("CI-REG-020 editor colors", () => {
  it("reports only active rules, including after a preset change or reopening an older backup", () => {
    const theme = editColorSettings("{}", false, palette("theme"));
    assert(Object.keys(theme.backup.semantic).length);
    assert.equal(managedSemanticCount(theme.backup), 0);
    const active = editColorSettings(theme.text, false, fixed, theme.backup);
    assert.equal(managedSemanticCount(active.backup), Object.keys(fixed.semantic).length);
    const custom = palette("theme", { function: "#123456" });
    const subset = editColorSettings(active.text, false, custom, active.backup);
    assert.equal(managedSemanticCount(subset.backup), Object.keys(custom.semantic).length);
    delete subset.backup.managedSemantic;
    assert.equal(managedSemanticCount(subset.backup), Object.keys(custom.semantic).length);
  });
  it("applies generated syntax rules to real C/C++ grammar tokens", async () => {
    await onig.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")));
    const colors = previewPalette("source-dark", { macroDefinition: "#123456", variadic: "#ABCDEF" });
    const registry = new Registry({
      onigLib: Promise.resolve(onig),
      theme: { settings: editorColorRules(colors).syntax },
      loadGrammar: async scope => {
        if (!["source.c", "source.cpp", "source.cpp.embedded.macro"].includes(scope)) return null;
        const file = "resources/textmate/" + scope.slice(7) + ".tmLanguage.json";
        return parseRawGrammar(readFileSync(file, "utf8"), file);
      },
    });
    try {
      for (const language of ["c", "cpp"]) {
        const grammar = await registry.loadGrammar("source." + language);
        assert(grammar);
        function foreground(line: string, word: string) {
          const { tokens } = grammar!.tokenizeLine2(line, INITIAL);
          const column = line.indexOf(word);
          let i = 0;
          while (i + 2 < tokens.length && tokens[i + 2] <= column) i += 2;
          return registry.getColorMap()[(tokens[i + 1] >>> 15) & 0x1ff];
        }
        const macro = "#define ASSERT(...) log( __VA_ARGS__ )";
        assert.equal(foreground(macro, "ASSERT"), colors.tokens.macroDefinition);
        assert.equal(foreground(macro, "__VA_ARGS__"), colors.tokens.variadic);
        const fn = "int sample(int arg) { return arg; }";
        assert.equal(foreground(fn, "sample"), colors.tokens.functionDefinition);
        assert.equal(foreground(fn, "arg"), colors.tokens.parameter);
        assert.equal(foreground(fn, "int"), colors.tokens.primitive);
      }
    } finally { registry.dispose(); }
  });

  it("maps the shared palette to language-bound selectors, not editor surface colors", () => {
    for (const name of ["fixed-dark", "fixed-light", "source-dark"]) {
      const { syntax, semantic } = palette(name);
      assert(Object.keys(semantic).every(key => /:(c|cpp)$/.test(key)));
      assert(syntax.every(rule => rule.scope.every(scope => /^source\.(c|cpp) /.test(scope))));
      assert.equal(semantic["function.definition:c"].bold, name === "source-dark");
      assert.equal(semantic["parameter:cpp"].italic, name !== "source-dark");
      assert(semantic["parameter.readonly:c"].italic);
      assert(!/workbench|background|lineNumber|fontFamily/.test(JSON.stringify({ syntax, semantic })));
    }
    for (const role of PREVIEW_TOKEN_TYPES) {
      const result = palette("theme", { [role]: "#012345" });
      assert(JSON.stringify(result).includes("#012345"), role);
    }
    assert.equal(fixed.semantic["variable.functionScope:c"].foreground, "#CED6E0");
    assert.equal(fixed.semantic["variable.fileScope:cpp"].foreground, "#F4A478");
    assert.equal(fixed.semantic["property.indirectCall:cpp"].foreground, "#F6CC88");
    assert.equal(fixed.semantic["property.functionPointer:c"].foreground, "#C1A7F3");
  });

  it("only emits explicit custom colors and their inherited roles in theme mode", () => {
    const empty = { semantic: {}, syntax: [] };
    assert.deepEqual(palette("theme", { variable: "bad" }), empty);
    const custom = palette("theme", { variable: "#123abc", localVariable: "#456def", string: "#777777" });
    assert.equal(custom.semantic["variable.fileScope:c"].foreground, "#123ABC");
    assert.equal(custom.semantic["variable.functionScope:c"].foreground, "#456DEF");
    assert.equal(custom.syntax.find(r => r.name === rulePrefix + "escape")?.settings.foreground, "#777777");
    assert(!/var\(|bold|italic|fontStyle/.test(JSON.stringify(custom)));
  });

  it("preserves JSONC, non-C rules, existing empty containers and unrelated workspace settings", () => {
    const initial = {
      folders: [{ path: "." }, { path: "../other" }],
      settings: {
        [semanticKey]: { enabled: false, rules: { "function:c": { foreground: "#222222", italic: true }, "function:go": "#999999" } },
        [syntaxKey]: { textMateRules: [{ scope: ["source.python"], settings: { foreground: "#888888" } }],
          "[*]": { textMateRules: [{ name: "manual" }] }, "[Other]": {} },
      },
    };
    const original = JSON.stringify(initial, null, 2).replace('"folders"', '// keep\n  "folders"');
    const a = editColorSettings(original, true, fixed);
    assert(a.text.includes("// keep"));
    assert.equal(parse(a.text).settings[semanticKey].rules["function:c"].foreground, "#E7C279");
    const b = editColorSettings(a.text, true, fixed, JSON.parse(JSON.stringify(a.backup)));
    assert.equal(b.text, a.text);
    const c = editColorSettings(b.text, true, undefined, b.backup);
    assert.deepEqual(parse(c.text), initial);
    assert(c.text.includes("// keep"));
  });

  it("keeps manual replacements and deletions through palette changes, theme and restore", () => {
    const a = editColorSettings("{}", false, fixed, undefined, true);
    const changed = parse(a.text);
    changed[semanticKey].rules["type:cpp"] = "#112233";
    delete changed[semanticKey].rules["struct:c"];
    const syntax = changed[syntaxKey]["[*]"].textMateRules;
    syntax.shift();
    syntax[0].settings.foreground = "#111111";
    const b = editColorSettings(JSON.stringify(changed), false, palette("fixed-light"), a.backup);
    assert.equal(managedSemanticCount(b.backup), Object.keys(fixed.semantic).length - 2);
    assert.equal(b.backup.syntax.length, fixed.syntax.length - 2);
    assert.equal(b.backup.exceptions.length, 4);
    assert.equal(parse(b.text)[semanticKey].rules["struct:c"], undefined);
    assert.equal(parse(b.text)[syntaxKey]["[*]"].textMateRules.length, syntax.length);
    const c = editColorSettings(b.text, false, palette("theme"), b.backup);
    const d = editColorSettings(c.text, false, fixed, c.backup);
    assert.equal(parse(d.text)[semanticKey].rules["type:cpp"], "#112233");
    const restored = parse(editColorSettings(d.text, false, undefined, d.backup, false).text);
    assert.deepEqual(restored, { [syncSetting]: false, [semanticKey]: { rules: { "type:cpp": "#112233" } },
      [syntaxKey]: { "[*]": { textMateRules: [syntax[0]] } } });
  });

  it("keeps a user rule added after enabling theme sync and before switching to a fixed palette", () => {
    const a = editColorSettings("{}", false, palette("theme"));
    const manual = { [semanticKey]: { rules: { "method:cpp": "#334455" } } };
    const b = editColorSettings(JSON.stringify(manual), false, fixed, JSON.parse(JSON.stringify(a.backup)));
    assert.equal(parse(b.text)[semanticKey].rules["method:cpp"], "#334455");
    assert.deepEqual(parse(editColorSettings(b.text, false, undefined, b.backup).text), manual);
  });

  it("refuses ambiguous or malformed settings and does not hide inherited wildcard rules", () => {
    for (const text of ["[", '{"a": 1, "a": 2}', '{"editor.semanticTokenColorCustomizations":{"rules":null}}']) {
      assert.throws(() => editColorSettings(text, false, fixed), /invalidSettings/);
    }
    assert.throws(() => editColorSettings("{}", false, fixed, undefined, true, true), /inheritedWildcard/);
    assert.equal(editColorSettings("{}", false, palette("theme")).text, "{}");
  });

  it("only writes native rules in a profile and keeps its switch, palette, and other languages", () => {
    const baseline = {
      [syncSetting]: false, "cInsight.codePreview.colorScheme": "fixed-light",
      [semanticKey]: { rules: { "function:c": "#777777" } },
      [syntaxKey]: { textMateRules: [{ name: "python" }], "[*]": { textMateRules: [{ name: "shared" }] } },
    };
    const a = editColorSettings(JSON.stringify(baseline), false, fixed, undefined, undefined, false, true);
    const result = parse(a.text);
    assert.equal(result[syncSetting], false);
    assert.equal(result["cInsight.codePreview.colorScheme"], "fixed-light");
    assert.deepEqual(result[syntaxKey]["[*]"], baseline[syntaxKey]["[*]"]);
    assert.equal(result[syntaxKey].textMateRules[0].name, "python");
    assert.equal(result[semanticKey].rules["function:c"].foreground, "#E7C279");
    const b = editColorSettings(a.text, false, undefined, a.backup, undefined, false, true);
    assert.deepEqual(parse(b.text), baseline);
    assert.throws(() => editColorSettings("{}", false, fixed, undefined, true, false, true), /target/);
  });

  it("detects direct workspace conflicts, ignoring unrelated selectors and additive syntax", () => {
    assert(shadowedUserRules(fixed, { rules: { "function:c": "#222222" } }, undefined));
    assert(shadowedUserRules(fixed, undefined, { textMateRules: [] }));
    assert(!shadowedUserRules(fixed, { rules: { "type:go": "#222222" } }, { "[*]": { textMateRules: [] } }));
    assert(!shadowedUserRules(palette("theme"), undefined, { textMateRules: [] }));
  });
});
