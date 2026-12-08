// Retain bounded tombstones so late diagnostics after didClose are also hidden.
const active = new Set<string>();
const closed = new Set<string>();
export function macroDocumentUriKey(uri: string): string {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "file:") return uri;
    const pathname = decodeURIComponent(parsed.pathname);
    return `file://${parsed.hostname.toLowerCase()}${process.platform === "win32" ? pathname.toLowerCase() : pathname}${parsed.search}${parsed.hash}`;
  } catch { return uri; }
}
export function registerPrivateMacroDocument(uri: string): () => void {
  uri = macroDocumentUriKey(uri);
  active.add(uri);
  return () => {
    active.delete(uri);
    closed.add(uri);
    while (closed.size > 256) closed.delete(closed.values().next().value!);
  };
}
export function isPrivateMacroDocument(uri: string): boolean {
  const key = macroDocumentUriKey(uri);
  return active.has(key) || closed.has(key);
}
