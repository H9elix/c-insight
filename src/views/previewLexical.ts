import type { PreviewTokenType } from "./previewColors";
import type { SyntaxSpan } from "./previewTextMateWorker";

const keywords = new Set(("alignas alignof asm auto break case catch class concept continue default delete do else enum " +
  "explicit export false for friend goto if namespace new noexcept nullptr operator private protected public requires " +
  "return sizeof static_assert struct switch template this throw true try typename union using while").split(" "));
const primitives = new Set("bool char char8_t char16_t char32_t double float int long short signed unsigned void wchar_t _Bool".split(" "));
const modifiers = new Set(("const constexpr consteval constinit extern inline mutable register restrict static thread_local " +
  "typedef virtual volatile override final _Atomic _Thread_local").split(" "));

// Match quotes and comments before punctuation. Decimal points and ellipses
// must not turn into member access; format and escape runs stay inside strings.
const lexemes = /\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|^\s*#\s*[a-zA-Z_]\w*|\b[a-zA-Z_]\w*|\b0[xX][\da-fA-F]+(?:\.[\da-fA-F]*)?|\b\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+|\.{3}|->\*?|::|\.\*?/g;
const stringDetails = /\\(?:x[\da-fA-F]+|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|.)|%(?:%|(?:\d+\$)?[-+0 #']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|ll|[hljztL])?[diuoxXfFeEgGaAcspn])/g;

function stringSpans(spans: SyntaxSpan[], token: string, start: number): void {
  let cursor = start;
  for (const part of token.matchAll(stringDetails)) {
    const offset = start + part.index;
    if (offset > cursor) spans.push({ start: cursor, end: offset, category: "string" });
    cursor = offset + part[0].length;
    spans.push({ start: offset, end: cursor, category: part[0][0] === "\\" ? "escape" : "format" });
  }
  if (cursor < start + token.length) spans.push({ start: cursor, end: start + token.length, category: "string" });
}

export function lexicalSpans(source: string): SyntaxSpan[] {
  const spans: SyntaxSpan[] = [];
  let macro = false;
  for (const match of source.matchAll(lexemes)) {
    const start = match.index, text = match[0], end = start + text.length;
    let category: PreviewTokenType | undefined;
    if (text[0] === "/") category = "comment";
    else if (text[0] === '"' || text[0] === "'") {
      stringSpans(spans, text, start);
      continue;
    } else if (text.includes("#")) {
      category = "directive";
      macro = text.endsWith("define");
    } else if (macro) {
      macro = false;
      category = "macroDefinition";
    } else if (text === "__VA_ARGS__" || text === "__VA_OPT__") category = "variadic";
    else if (primitives.has(text)) category = "primitive";
    else if (modifiers.has(text)) category = "modifier";
    else if (keywords.has(text)) category = "keyword";
    else if (/^\.?\d/.test(text)) category = "number";
    else if (/^(\.\*?|::|->\*?)$/.test(text)) category = "memberAccess";
    if (category) spans.push({start, end, category});
  }
  return spans;
}

// The C grammar often leaves both sides of goto and C23 attributes unscoped.
// Only fill clear gaps. Existing syntax (including multiline comments/raw strings) wins.
export function fillSyntaxGaps(source: string, spans: readonly SyntaxSpan[]): readonly SyntaxSpan[] {
  if (!source.includes("goto") && !source.includes(":") && !source.includes("[[")) return spans;
  const extra: SyntaxSpan[] = [];
  let cursor = 0;
  for (const match of source.matchAll(/^\s*(?!case\b|default\b|public\b|protected\b|private\b)([a-zA-Z_]\w*)\s*:(?!:)|\bgoto\s+([a-zA-Z_]\w*)|\[\[\s*([a-zA-Z_]\w*)\s*\]\]/g)) {
    const name = match[1] ?? match[2] ?? match[3];
    const start = match.index + match[0].lastIndexOf(name), end = start + name.length;
    while (cursor < spans.length && spans[cursor].end <= start) cursor++;
    if (!spans[cursor] || spans[cursor].start >= end) {
      extra.push({start, end, category: match[3] ? "attribute" : "label"});
    }
  }
  return extra.length ? [...spans, ...extra].sort((a, b) => a.start - b.start) : spans;
}
