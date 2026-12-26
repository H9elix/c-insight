export type PreviewColorScheme = "theme" | "fixed-dark" | "fixed-light" | "source-dark";

export const builtinPreviewTimeout = (configured: number) => Math.min(configured, 250);

/** Keys are shared by semantic spans and the lexical fallback. No CSS input. */
export const PREVIEW_TOKEN_TYPES = [
  "namespace", "type", "class", "struct", "interface", "enum", "typeParameter",
  "function", "method", "variable", "parameter", "property", "enumMember",
  "event", "macro", "label", "decorator", "keyword", "string", "comment",
  "number", "operator",
  "functionDefinition", "methodDefinition", "localVariable", "globalVariable",
  "fileVariable", "staticVariable", "functionPointer", "indirectCall",
  "macroDefinition", "directive", "primitive", "modifier",
  "escape", "format", "variadic", "memberAccess",
  "attribute",
] as const;

export type PreviewTokenType = typeof PREVIEW_TOKEN_TYPES[number];

/** A guard test requires this to cover every non-color preview setting. */
export const PREVIEW_CONTENT_SETTINGS = [
  "linesBefore", "linesAfter", "semanticHighlighting", "semanticTokenTimeout",
  "semanticTokenCacheSize", "semanticTokenCacheMaximumMegabytes",
  "incrementalLoading", "loadBatchLines", "maximumLoadedLines",
  "restoreScrollPositions", "maximumScrollPositions",
] as const;

interface SurfaceColors {
  background: string;
  foreground: string;
  lineNumber: string;
  lineHighlight: string;
  focusBorder: string;
  matchBackground: string;
  matchBorder: string;
}

export interface PreviewColorStyle {
  scheme: PreviewColorScheme;
  css: string;
  invalidTokens: string[];
}

const keyword = "var(--vscode-symbolIcon-keywordForeground, #c586c0)";
const variable = "var(--vscode-symbolIcon-variableForeground, #9cdcfe)";
const type = "var(--vscode-symbolIcon-classForeground, #4ec9b0)";
const method = "var(--vscode-symbolIcon-methodForeground, #dcdcaa)";

const THEME_TOKENS: Record<PreviewTokenType, string> = {
  namespace: "var(--vscode-symbolIcon-namespaceForeground, #4ec9b0)",
  type, class: type, struct: type, interface: type, enum: type, typeParameter: type,
  function: method, method, variable, parameter: variable, property: variable,
  enumMember: variable, event: variable,
  macro: "var(--vscode-symbolIcon-constantForeground, #c586c0)",
  label: "var(--vscode-symbolIcon-keyForeground, #c8c8c8)",
  decorator: "var(--vscode-editor-foreground)",
  keyword,
  string: "var(--vscode-symbolIcon-stringForeground, #ce9178)",
  comment: "var(--vscode-editorLineNumber-foreground)",
  number: "var(--vscode-symbolIcon-numberForeground, #b5cea8)",
  operator: "var(--vscode-symbolIcon-operatorForeground, var(--vscode-editor-foreground))",
  functionDefinition: "var(--vscode-symbolIcon-functionForeground, #FFE495)",
  methodDefinition: "var(--vscode-symbolIcon-methodForeground, #F8D68A)",
  localVariable: variable,
  globalVariable: "var(--vscode-symbolIcon-constantForeground, #FFBA92)",
  fileVariable: "var(--vscode-symbolIcon-fieldForeground, #F3A479)",
  staticVariable: "var(--vscode-symbolIcon-fieldForeground, #F5A879)",
  functionPointer: "var(--vscode-symbolIcon-eventForeground, #C0A8FF)",
  indirectCall: "var(--vscode-symbolIcon-functionForeground, #FFD08A)",
  macroDefinition: "var(--vscode-symbolIcon-constantForeground, #EAA4DA)",
  directive: keyword,
  primitive: type,
  modifier: keyword,
  escape: "var(--vscode-symbolIcon-constantForeground, #D7BA7D)",
  format: "var(--vscode-symbolIcon-keyForeground, #F6CA83)",
  variadic: "var(--vscode-symbolIcon-constantForeground, #E6A1C8)",
  memberAccess: "var(--vscode-symbolIcon-operatorForeground, #B4C5D9)",
  attribute: "var(--vscode-symbolIcon-classForeground, #D9B2F3)",
};

const DARK_TOKENS: Record<PreviewTokenType, string> = {
  namespace: "#4EC9B0", type: "#4EC9B0", class: "#4EC9B0", struct: "#4EC9B0",
  interface: "#4EC9B0", enum: "#4EC9B0", typeParameter: "#4EC9B0",
  function: "#DCDCAA", method: "#DCDCAA", variable: "#9CDCFE",
  parameter: "#9CDCFE", property: "#9CDCFE", enumMember: "#B5CEA8",
  event: "#9CDCFE", macro: "#C586C0", label: "#C8C8C8", decorator: "#DCDCAA",
  keyword: "#C586C0", string: "#CE9178", comment: "#6A9955",
  number: "#B5CEA8", operator: "#D4D4D4",
  functionDefinition: "#FFE495", methodDefinition: "#F8D68A", localVariable: "#9CDCFE",
  globalVariable: "#FFBA92", fileVariable: "#F3A479", staticVariable: "#F5A879",
  functionPointer: "#C0A8FF", indirectCall: "#FFD08A", macroDefinition: "#EAA4DA",
  directive: "#B693D9", primitive: "#75BFFF", modifier: "#89AAE2",
  escape: "#D7BA7D", format: "#F6CA83", variadic: "#E6A1C8",
  memberAccess: "#B4C5D9", attribute: "#D9B2F3",
};

const LIGHT_TOKENS: Record<PreviewTokenType, string> = {
  namespace: "#267F99", type: "#267F99", class: "#267F99", struct: "#267F99",
  interface: "#267F99", enum: "#267F99", typeParameter: "#267F99",
  function: "#795E26", method: "#795E26", variable: "#001080",
  parameter: "#001080", property: "#001080", enumMember: "#098658",
  event: "#001080", macro: "#AF00DB", label: "#000000", decorator: "#795E26",
  keyword: "#0000FF", string: "#A31515", comment: "#008000",
  number: "#098658", operator: "#000000",
  functionDefinition: "#634414", methodDefinition: "#704113", localVariable: "#001080",
  globalVariable: "#924421", fileVariable: "#934F0C", staticVariable: "#8D4910",
  functionPointer: "#6438A5", indirectCall: "#865700", macroDefinition: "#952884",
  directive: "#793696", primitive: "#125CA1", modifier: "#345B95",
  escape: "#955800", format: "#85430D", variadic: "#8F2865",
  memberAccess: "#485971", attribute: "#814487",
};

const SOURCE_TOKENS: Record<PreviewTokenType, string> = {
  namespace: "#76BCC0", type: "#62D0B9", class: "#62D0B9",
  struct: "#62D0B9", interface: "#62D0B9", enum: "#62D0B9",
  typeParameter: "#8FD5C2", function: "#E7C279", method: "#E7C279",
  variable: "#CED6E0", parameter: "#85CAFF", property: "#B7A9EB",
  enumMember: "#B3D98C", event: "#B7A9EB", macro: "#E19BD7",
  label: "#E49CB5", decorator: "#CE9BDE", keyword: "#EF92A9",
  string: "#E9AF87", comment: "#839C8A", number: "#AED48B",
  operator: "#A8B5C6",
  functionDefinition: "#F8D68A", methodDefinition: "#F8D68A", localVariable: "#CED6E0",
  globalVariable: "#FFAC86", fileVariable: "#F4A478", staticVariable: "#F4A478",
  functionPointer: "#C1A7F3", indirectCall: "#F6CC88", macroDefinition: "#E19BD7",
  directive: "#B48ACA", primitive: "#89AFE3", modifier: "#9EAED3",
  escape: "#E7C279", format: "#E7C279", variadic: "#E19BD7",
  memberAccess: "#A8B5C6", attribute: "#CE9BDE",
};

const PALETTES: Record<PreviewColorScheme, Record<PreviewTokenType, string>> = {
  theme: THEME_TOKENS, "fixed-dark": DARK_TOKENS, "fixed-light": LIGHT_TOKENS, "source-dark": SOURCE_TOKENS,
};

const SURFACES: Record<PreviewColorScheme, SurfaceColors> = {
  theme: {
    background: "transparent", foreground: "var(--vscode-editor-foreground)",
    lineNumber: "var(--vscode-editorLineNumber-foreground)",
    lineHighlight: "var(--vscode-editor-selectionBackground)",
    focusBorder: "var(--vscode-focusBorder)",
    matchBackground: "var(--vscode-editor-findMatchHighlightBackground)",
    matchBorder: "var(--vscode-editor-findMatchHighlightBorder, var(--vscode-focusBorder))",
  },
  "fixed-dark": {
    background: "#1E1E1E", foreground: "#D4D4D4", lineNumber: "#858585",
    lineHighlight: "#264F78", focusBorder: "#007ACC",
    matchBackground: "#5B4B18", matchBorder: "#D7BA7D",
  },
  "fixed-light": {
    background: "#FFFFFF", foreground: "#000000", lineNumber: "#6E7681",
    lineHighlight: "#DCEBFA", focusBorder: "#007ACC",
    matchBackground: "#FFF2B2", matchBorder: "#B89500",
  },
  "source-dark": {
    background: "#161B22", foreground: "#C7CED8", lineNumber: "#8090A3",
    lineHighlight: "#24394B", focusBorder: "#60B9D4",
    matchBackground: "#534327", matchBorder: "#DDB568",
  },
};

export const syntaxBases: Partial<Record<PreviewTokenType, PreviewTokenType>> = {
  macroDefinition: "macro", functionDefinition: "function", methodDefinition: "method",
  format: "string", escape: "string", modifier: "keyword", primitive: "type",
  directive: "macro", memberAccess: "operator",
};

// Order matters for tokens with several modifiers (e.g. an indirect call
// through a file-local pointer). Both renderers use the same precedence.
export const semanticRoles: ReadonlyArray<readonly [PreviewTokenType, string, PreviewTokenType]> = [
  ["function", "definition", "functionDefinition"],
  ["method", "definition", "methodDefinition"],
  ["macro", "declaration", "macroDefinition"],
  ["macro", "definition", "macroDefinition"],
  ["variable", "functionScope", "localVariable"],
  ["variable", "globalScope", "globalVariable"],
  ["variable", "static", "staticVariable"],
  ["variable", "fileScope", "fileVariable"],
  ["variable", "classScope", "property"],
  ...(["variable", "parameter", "property", "type"] as const).flatMap(base => [
    [base, "functionPointer", "functionPointer"] as const,
    [base, "indirectCall", "indirectCall"] as const,
  ]),
];

export const definitionTypes = ["function", "method", "macro", "type", "class", "struct", "enum", "interface"] as const;

export function previewPalette(scheme: unknown, overrides: unknown) {
  const selected: PreviewColorScheme = scheme === "fixed-dark" || scheme === "fixed-light" || scheme === "source-dark"
    ? scheme : "theme";
  const tokens = { ...PALETTES[selected] };
  const customized = new Set<string>();
  const invalidTokens: string[] = [];
  if (overrides !== undefined) {
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
      invalidTokens.push("tokenColors");
    } else {
      for (const [key, value] of Object.entries(overrides)) {
        if (!(PREVIEW_TOKEN_TYPES as readonly string[]).includes(key)) {
          if (!invalidTokens.includes("unknown token")) invalidTokens.push("unknown token");
        } else if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
          invalidTokens.push(key);
        } else {
          tokens[key as PreviewTokenType] = value.toUpperCase();
          customized.add(key);
        }
      }
    }
  }
  function colorKey(key: PreviewTokenType, base?: PreviewTokenType): PreviewTokenType {
    return base && customized.has(base) && !customized.has(key) ? base : key;
  }
  return {
    scheme: selected, tokens, invalidTokens, colorKey, customized,
    boldDefinitions: selected === "source-dark",
    italicParameters: selected !== "source-dark",
  };
}

export function previewColorStyle(scheme: unknown, overrides: unknown): PreviewColorStyle {
  const { scheme: selected, tokens, invalidTokens, colorKey, boldDefinitions, italicParameters } = previewPalette(scheme, overrides);
  const surfaces = Object.entries(SURFACES[selected])
    .map(([key, value]) => `--ci-preview-${key}: ${value};`);
  const colors = PREVIEW_TOKEN_TYPES.map(key => `--ci-preview-${key}: ${tokens[key]};`);
  const selectors: Partial<Record<PreviewTokenType, string[]>> = {
    keyword: [".kw", ".sem-modification"], string: [".str"],
    comment: [".comment"], number: [".num"],
  };
  const rules = PREVIEW_TOKEN_TYPES.map(key => {
    const names = [`.sem-${key}`, ...(selectors[key] ?? [])];
    return `${[...names, `.syn-${key}`].join(", ")} { color: var(--ci-preview-${key}); }`;
  });
  for (const key of PREVIEW_TOKEN_TYPES) {
    const base = colorKey(key, syntaxBases[key]);
    if (base !== key) {
      rules.push(`.syn-${key} { color: var(--ci-preview-${base}); }`);
    }
  }
  // Keep previously customized base colors until a more specific override is set.
  // All compound selectors have equal specificity; indirect calls win over pointers.
  for (const [base, modifier, key] of semanticRoles) {
    const color = colorKey(key, base);
    rules.push(`.sem-${base}.sem-mod-${modifier} { color: var(--ci-preview-${color}); }`);
  }
  if (!italicParameters) rules.push(".sem-parameter:not(.sem-mod-readonly) { font-style: normal; }");
  if (boldDefinitions) {
    rules.push(".sem-macro.sem-mod-declaration, .syn-macroDefinition, .syn-functionDefinition, .syn-methodDefinition, " +
      `:is(${definitionTypes.map(key => ".sem-" + key).join(",")}).sem-mod-definition { font-weight: bold; }`);
  }
  return {
    scheme: selected,
    css: `.code {\n${[...surfaces, ...colors].join("\n")}\n}\n${rules.join("\n")}`,
    invalidTokens,
  };
}
