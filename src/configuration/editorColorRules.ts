import {
  definitionTypes, previewPalette, semanticRoles, syntaxBases, type PreviewTokenType,
} from "../views/previewColors";

export interface EditorColorRules {
  semantic: Record<string, { foreground?: string; italic?: boolean; bold?: boolean }>;
  syntax: Array<{ name: string; scope: string[]; settings: { foreground: string; fontStyle?: string } }>;
}

const semanticTypes = [
  "namespace", "type", "class", "struct", "interface", "enum", "typeParameter", "function", "method",
  "variable", "parameter", "property", "enumMember", "event", "macro", "label", "decorator", "keyword",
  "string", "comment", "number", "operator", "modifier",
] as const;

// Match the bundled C/C++ grammars. Some roles (notably variable scope)
// require an engine token: never guess them from a generic identifier.
const scopes: Partial<Record<PreviewTokenType, string[]>> = {
  keyword: ["keyword", "storage", "constant.language"],
  string: ["string"], comment: ["comment"], number: ["constant.numeric", "keyword.other.unit"],
  operator: ["keyword.operator", "storage.modifier.pointer", "storage.modifier.reference"],
  function: ["entity.name.function", "support.function"], method: ["entity.name.function.member"],
  functionDefinition: ["meta.function.definition.parameters entity.name.function", "entity.name.function.definition"],
  methodDefinition: ["meta.function.definition.parameters entity.name.function.member"],
  variable: ["variable"], parameter: ["variable.parameter"],
  property: ["variable.other.property", "variable.other.member", "variable.other.object.property", "entity.name.variable.field"],
  type: ["entity.name.type", "support.type", "support.class"], typeParameter: ["entity.name.type.template"],
  namespace: ["entity.name.namespace"], label: ["entity.name.label"],
  macro: ["entity.name.function.preprocessor", "constant.other.macro"],
  macroDefinition: ["meta.preprocessor.macro entity.name.function.preprocessor"],
  directive: ["keyword.control.directive", "punctuation.definition.directive"],
  primitive: ["storage.type.built-in", "storage.type.primitive", "support.type.primitive"],
  modifier: ["storage.modifier", "storage.type.modifier", "keyword.other.typedef"],
  escape: ["constant.character.escape"], format: ["constant.other.placeholder"],
  variadic: ["punctuation.vararg-ellipses", ...["VA_ARGS", "VA_OPT"].flatMap(key => [
    "entity.name.other.preprocessor.macro.predefined." + key,
    "entity.name.other.preprocessor.macro.predefined.probably." + key,
  ])],
  memberAccess: ["punctuation.separator.pointer-access", "punctuation.separator.dot-access", "punctuation.separator.scope-resolution"],
  attribute: ["entity.other.attribute", "support.other.attribute", "punctuation.section.attribute"],
};

export const rulePrefix = "C Insight · ";

export function editorColorRules(palette: ReturnType<typeof previewPalette>): EditorColorRules {
  const { tokens, colorKey, scheme, customized, boldDefinitions, italicParameters } = palette;
  const fixed = scheme !== "theme";
  function color(key: PreviewTokenType, base?: PreviewTokenType) {
    const role = colorKey(key, base);
    return fixed || customized.has(role) ? tokens[role] : undefined;
  }
  const semantic: EditorColorRules["semantic"] = {};
  const syntax: EditorColorRules["syntax"] = [];
  for (const language of ["c", "cpp"]) {
    for (const type of semanticTypes) {
      const foreground = color(type, syntaxBases[type]);
      if (foreground) semantic[type + ":" + language] = { foreground };
    }
    for (const [type, modifier, role] of semanticRoles) {
      const foreground = color(role, type);
      if (foreground) semantic[type + "." + modifier + ":" + language] = { foreground };
    }
    if (fixed) {
      semantic["parameter:" + language].italic = italicParameters;
      semantic["*.readonly:" + language] = { italic: true };
      semantic["parameter.readonly:" + language] = { italic: true };
      for (const type of definitionTypes) {
        const selector = type + ".definition:" + language;
        semantic[selector] = { ...semantic[selector], bold: boldDefinitions };
      }
      semantic["macro.declaration:" + language].bold = boldDefinitions;
    }
  }
  for (const [name, patterns] of Object.entries(scopes)) {
    const key = name as PreviewTokenType;
    const foreground = color(key, syntaxBases[key]);
    if (!foreground) continue;
    const settings: EditorColorRules["syntax"][number]["settings"] = { foreground };
    if (fixed && key.endsWith("Definition")) settings.fontStyle = boldDefinitions ? "bold" : "";
    if (fixed && key === "parameter") settings.fontStyle = italicParameters ? "italic" : "";
    syntax.push({
      name: rulePrefix + key,
      scope: ["source.c", "source.cpp"].flatMap(root => patterns.map(pattern => root + " " + pattern)),
      settings,
    });
  }
  return { semantic, syntax };
}
