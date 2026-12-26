import type { SyntaxSpan } from "./previewTextMateWorker";
import { fillSyntaxGaps, lexicalSpans } from "./previewLexical";

export function highlightCppLine(line: string): string {
  return highlightTarget(line, 0, 0);
}

export function highlightTarget(source: string, start: number, end: number): string {
  return renderSyntaxLine(source, lexicalSpans(source), start, end, [], true);
}

export interface SemanticTokenLegendLike {
  tokenTypes: readonly string[];
  tokenModifiers: readonly string[];
}

export interface SemanticTokenSpan {
  line: number;
  start: number;
  length: number;
  type: string;
  modifiers: readonly string[];
}

export function decodeSemanticTokens(
  data: Uint32Array,
  legend: SemanticTokenLegendLike,
  startLine: number,
  endLine: number,
): Map<number, SemanticTokenSpan[]> {
  const result = new Map<number, SemanticTokenSpan[]>();
  let line = 0;
  let start = 0;
  for (let index = 0; index + 4 < data.length; index += 5) {
    const deltaLine = data[index];
    line += deltaLine;
    start = deltaLine === 0 ? start + data[index + 1] : data[index + 1];
    if (line < startLine || line > endLine) {
      continue;
    }
    const type = legend.tokenTypes[data[index + 3]];
    if (!type) {
      continue;
    }
    const modifierBits = data[index + 4];
    const modifiers = legend.tokenModifiers.filter(
      (_modifier, bit) => bit < 32 && (modifierBits & (1 << bit)) !== 0,
    );
    const span: SemanticTokenSpan = {
      line,
      start,
      length: data[index + 2],
      type,
      modifiers,
    };
    const lineTokens = result.get(line);
    if (lineTokens) {
      lineTokens.push(span);
    } else {
      result.set(line, [span]);
    }
  }
  return result;
}

export function highlightSemanticLine(
  source: string,
  tokens: readonly SemanticTokenSpan[],
  target?: { start: number; end: number },
  usage?: { semantic: boolean },
): string {
  const normalized = tokens
    .map((token) => ({
      ...token,
      start: Math.max(0, Math.min(token.start, source.length)),
      length: Math.max(
        0,
        Math.min(token.start + token.length, source.length) -
          Math.max(0, token.start),
      ),
    }))
    .filter((token) => token.length > 0)
    .sort((left, right) => left.start - right.start);
  return renderSyntaxLine(source, lexicalSpans(source), target?.start ?? 0, target?.end ?? 0, normalized, true, usage);
}

const lexicalClasses: Partial<Record<SyntaxSpan["category"], string>> = {
  keyword: "kw", number: "num", string: "str", comment: "comment",
};
const protectedSyntax = new Set(["comment", "string", "escape", "format", "variadic", "directive", "attribute"]);

export function renderSyntaxLine(source: string, syntaxSpans: readonly SyntaxSpan[], targetStart: number, targetEnd: number,
  tokens: readonly SemanticTokenSpan[] = [], lexical = false, usage?: { semantic: boolean }): string {
  const spans = fillSyntaxGaps(source, syntaxSpans);
  targetStart = Math.max(0, Math.min(targetStart, source.length));
  targetEnd = Math.max(targetStart, Math.min(targetEnd, source.length));
  const boundaries = new Set([0, source.length]);
  for (const span of spans) {
    boundaries.add(span.start);
    boundaries.add(span.end);
  }
  for (const token of tokens) {
    boundaries.add(Math.min(token.start, source.length));
    boundaries.add(Math.min(token.start + token.length, source.length));
  }
  boundaries.add(Math.min(targetStart, source.length));
  boundaries.add(Math.min(targetEnd, source.length));
  const positions = [...boundaries].sort((a, b) => a - b);
  let cursor = 0, semantic = 0;
  let html = "";
  for (let index = 1; index < positions.length; index++) {
    const start = positions[index - 1];
    const end = positions[index];
    while (cursor < spans.length && spans[cursor].end <= start) cursor++;
    const span = spans[cursor];
    while (semantic < tokens.length && tokens[semantic].start + tokens[semantic].length <= start) semantic++;
    const token = tokens[semantic];
    let segment = escapeHtml(source.slice(start, end));
    const syntax = span && span.start <= start ? span.category : undefined;
    if (token && token.start <= start && !(syntax && protectedSyntax.has(syntax)) &&
        !(syntax === "memberAccess" && token.type === "operator")) {
      if (usage) usage.semantic = true;
      segment = `<span class="${semanticTokenClasses(token)}">${segment}</span>`;
    } else if (syntax) {
      const className = lexical && lexicalClasses[syntax] || `syn-${syntax}`;
      segment = `<span class="${className}">${segment}</span>`;
    }
    if (targetStart <= start && end <= targetEnd) segment = `<mark class="target-symbol">${segment}</mark>`;
    html += segment;
  }
  return html || " ";
}

function semanticTokenClasses(token: SemanticTokenSpan): string {
  const classes = ["sem", `sem-${cssIdentifier(token.type)}`];
  if (NAVIGABLE_SEMANTIC_TOKEN_TYPES.has(token.type)) {
    classes.push("sem-navigable");
  }
  for (const modifier of token.modifiers) {
    classes.push(`sem-mod-${cssIdentifier(modifier)}`);
  }
  return classes.join(" ");
}

const NAVIGABLE_SEMANTIC_TOKEN_TYPES = new Set([
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "label",
  "decorator",
]);

function cssIdentifier(value: string): string {
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, "-");
  return safe || "unknown";
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
