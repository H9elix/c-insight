import iconv from "iconv-lite";
import { analyse } from "chardet";
import { TextDecoder } from "node:util";

export interface SourceEncodingPolicy {
  encoding: string; autoGuessEncoding: boolean; candidateGuessEncodings: string[];
  gb18030Fallback?: boolean;
  override?: string;
}
export interface DecodedSource { text: string; encoding: string; origin: "bom" | "utf16" | "guess" | "configured" | "gb18030" | "manual"; fallback: boolean }
export class SourceDecodingError extends Error {
  constructor(readonly reason: "encoding" | "binary", message: string, readonly canTryGB18030 = false) { super(message); }
}
const DEFAULT_POLICY: SourceEncodingPolicy = { encoding: "utf8", autoGuessEncoding: false, candidateGuessEncodings: [] };
const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
export function normalizeEncoding(name: string): string {
  const key = normalize(name);
  return ({ utf8bom: "utf8", cp936: "gbk", windows936: "gbk", ms936: "gbk", cp950: "big5", shiftjis: "shiftjis", sjis: "shiftjis" } as Record<string, string>)[key] ?? key;
}
export function sourceEncodingPolicy(value?: Partial<SourceEncodingPolicy>): SourceEncodingPolicy {
  const encoding = normalizeEncoding(value?.encoding ?? DEFAULT_POLICY.encoding);
  return { encoding, autoGuessEncoding: value?.autoGuessEncoding === true,
    candidateGuessEncodings: [...new Set((value?.candidateGuessEncodings ?? []).map(normalizeEncoding).filter(name => iconv.encodingExists(name)))].sort(),
    gb18030Fallback: encoding === "utf8" && value?.gb18030Fallback ? true : undefined,
    override: value?.override ? normalizeEncoding(value.override) : undefined };
}
export function encodingFingerprint(value?: Partial<SourceEncodingPolicy>): string { return JSON.stringify(sourceEncodingPolicy(value)); }

/** Decode bytes before parsing; never open editor documents or change source files. */
export function decodeSource(bytes: Buffer, value?: Partial<SourceEncodingPolicy>): DecodedSource {
  const policy = sourceEncodingPolicy(value);
  let encoding = policy.override ?? policy.encoding, origin: DecodedSource["origin"] = "configured", fallback = false;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { encoding = "utf8"; origin = "bom"; }
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = "utf16le"; origin = "bom"; }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = "utf16be"; origin = "bom"; }
  else {
    const sample = bytes.subarray(0, 512);
    if (sample.includes(0)) {
      const le = sample.every((byte, i) => i % 2 ? byte === 0 : byte !== 0);
      const be = sample.every((byte, i) => i % 2 ? byte !== 0 : byte === 0);
      if (le || be) { encoding = le ? "utf16le" : "utf16be"; origin = "utf16"; }
      else if (encoding !== "utf16le" && encoding !== "utf16be") throw new SourceDecodingError("binary", "Binary source file");
    }
    if (origin === "configured" && !policy.override && !policy.gb18030Fallback && policy.autoGuessEncoding) {
      // Bound detector work. Empty/all-unsupported candidates mean unrestricted guessing.
      const matches = analyse(bytes.subarray(0, 64 * 1024));
      const candidates = policy.candidateGuessEncodings;
      const guessed = matches.find(match => match.confidence >= 20 && normalize(match.name) !== "ascii" &&
        iconv.encodingExists(match.name) && (!candidates.length || candidates.some(candidate => detectorFamily(candidate) === detectorFamily(match.name))));
      if (guessed) {
        const family = detectorFamily(guessed.name);
        encoding = candidates.includes(policy.encoding) && detectorFamily(policy.encoding) === family ? policy.encoding :
          candidates.find(candidate => detectorFamily(candidate) === family) ?? normalizeEncoding(guessed.name);
        origin = "guess";
      } else fallback = true;
    }
  }
  if (policy.override) {
    if (encoding !== policy.override) throw new SourceDecodingError("encoding", `BOM or UTF-16 signature indicates ${encoding}, not ${policy.override}`);
    origin = "manual";
  }
  let text: string;
  // Only failed, unforced UTF-8 reads can benefit from enabling this fallback.
  const canTryGB18030 = policy.encoding === "utf8" && !policy.gb18030Fallback && (origin === "configured" || origin === "guess");
  try { text = decodeValidated(bytes, encoding, canTryGB18030); }
  catch (error) {
    if (origin === "configured" && policy.gb18030Fallback && error instanceof SourceDecodingError && error.reason === "encoding") {
      const decoded = decodeValidated(bytes, "gb18030");
      if (!iconv.encode(decoded, "gb18030").equals(bytes)) throw new SourceDecodingError("encoding", "GB18030 round-trip failed");
      return { text: decoded, encoding: "gb18030", origin: "gb18030", fallback: false };
    }
    if (origin !== "guess" || encoding === policy.encoding) throw error;
    // A sample can look valid while later bytes disprove it. Try only the configured fallback.
    text = decodeValidated(bytes, policy.encoding, canTryGB18030); encoding = policy.encoding; origin = "configured"; fallback = true;
  }
  return { text, encoding, origin, fallback };
}
function decodeValidated(bytes: Buffer, encoding: string, canTryGB18030 = false): string {
  if (!iconv.encodingExists(encoding)) throw new SourceDecodingError("encoding", `Unsupported source encoding: ${encoding}`);
  if (!encoding.startsWith("utf16") && bytes.includes(0)) throw new SourceDecodingError("binary", "Binary source file");
  let text: string;
  try {
    // Native fatal decoding validates common encodings without treating a literal U+FFFD as corruption.
    // iconv supplies the actual text, matching the editor's codec family, including GB18030.
    let validator: TextDecoder | undefined;
    try { validator = new TextDecoder(decoderLabel(encoding), { fatal: true }); } catch { /* Other iconv codecs remain supported. */ }
    const validated = validator?.decode(bytes);
    text = validated !== undefined && ["utf8", "utf16le", "utf16be"].includes(encoding) ? validated : iconv.decode(bytes, encoding);
    // ICU can accept a GB18030 sequence that iconv's narrower GBK table replaces.
    if ((!validator || validated !== text) && text.includes("\ufffd") && !iconv.encode(text, encoding).equals(bytes)) {
      throw new Error("Decoder replacement characters");
    }
  } catch { throw new SourceDecodingError("encoding", `Source bytes are not valid ${encoding}`, canTryGB18030); }
  if (text.includes("\0")) throw new SourceDecodingError("binary", "Decoded source contains NUL characters");
  return text;
}
function detectorFamily(name: string): string {
  const key = normalizeEncoding(name);
  return ["gbk", "gb2312", "gb18030"].includes(key) ? "gb18030" : key;
}
function decoderLabel(encoding: string): string {
  return ({ utf8: "utf-8", utf16le: "utf-16le", utf16be: "utf-16be", shiftjis: "shift_jis", eucjp: "euc-jp", euckr: "euc-kr" } as Record<string, string>)[encoding]
    ?? encoding.replace(/^windows(\d+)$/, "windows-$1");
}
