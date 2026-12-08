import iconv from "iconv-lite";
import { TextDecoder } from "node:util";
import type { Location, Position } from "vscode-languageserver-protocol";
import { macroDocumentUriKey } from "./privateMacroDocuments";

export interface MacroEncodingRisk {
  name: string;
  position: Position;
  diskOffset: number;
  utf8Offset: number;
}

export function macroDefinitionPosition(text: string, position: Position): { name: string; position: Position } | undefined {
  const line = text.split("\n")[position.line];
  if (line === undefined) return undefined;
  const match = /^[\t ]*#[\t ]*define[\t ]+([A-Za-z_][A-Za-z_0-9]*)\b/.exec(line);
  if (!match) return undefined;
  const character = match[0].length - match[1].length;
  if (position.character < character || position.character > character + match[1].length) return undefined;
  return { name: match[1], position: { line: position.line, character } };
}

/** Match the actual saved editor text, not the configured (possibly guessed) encoding. */
export function macroEncodingRisk(bytes: Buffer, text: string, position: Position): MacroEncodingRisk | undefined {
  const macro = macroDefinitionPosition(text, position);
  if (!macro || bytes.equals(Buffer.from(text, "utf8"))) return undefined;
  try { new TextDecoder("gb18030", { fatal: true }).decode(bytes); } catch { return undefined; }
  if (iconv.decode(bytes, "gb18030") !== text) return undefined;
  let diskStart = 0, textStart = 0;
  for (let line = 0; line < position.line; line++) {
    diskStart = bytes.indexOf(10, diskStart) + 1;
    textStart = text.indexOf("\n", textStart) + 1;
    if (!diskStart || !textStart) return undefined;
  }
  const diskOffset = diskStart + macro.position.character;
  if (!bytes.subarray(diskOffset, diskOffset + macro.name.length).equals(Buffer.from(macro.name))) return undefined;
  const utf8Offset = Buffer.byteLength(text.slice(0, textStart + macro.position.character), "utf8");
  return diskOffset === utf8Offset ? undefined : { ...macro, diskOffset, utf8Offset };
}

/** Only rewrite the verified offset component; never construct identity from a name alone. */
export function diskMacroUsr(usr: string | undefined, risk: MacroEncodingRisk): string | undefined {
  if (!usr) return undefined;
  const suffix = `@${risk.utf8Offset}@macro@${risk.name}`;
  return usr.startsWith("c:") && usr.endsWith(suffix)
    ? usr.slice(0, -suffix.length) + `@${risk.diskOffset}@macro@${risk.name}` : undefined;
}

export function mergeMacroReferences(original: Location[], recovered: Location[], uri: string, risk: MacroEncodingRisk, includeDeclaration: boolean): Location[] {
  const result = new Map<string, Location>();
  for (const item of [...original, ...recovered]) {
    const documentKey = macroDocumentUriKey(item.uri);
    if (!includeDeclaration && documentKey === macroDocumentUriKey(uri) && item.range.start.line === risk.position.line &&
      item.range.start.character === risk.position.character) continue;
    const { start, end } = item.range;
    result.set(`${documentKey}:${start.line}:${start.character}:${end.line}:${end.character}`, item);
  }
  return [...result.values()];
}
