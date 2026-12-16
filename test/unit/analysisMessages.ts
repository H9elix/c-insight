import { readFileSync } from "node:fs";
import type { l10n } from "vscode";

// Exercise the actual VSIX message keys and named placeholders without a language pack.
function messages(bundle: Record<string, string>): Pick<typeof l10n, "t"> {
  const format = (key: string, args: Record<string, unknown> = {}) => {
    const template = bundle[key];
    if (typeof template !== "string") throw new Error(`Missing message: ${key}`);
    return template.replace(/\{(\w+)\}/g, (_, name: string) => {
      if (!(name in args)) throw new Error(`Missing ${name} for ${key}`);
      return String(args[name]);
    });
  };
  return { t: format as typeof l10n.t };
}

export const english = messages(JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8")));
export const chinese = messages(JSON.parse(readFileSync("l10n/bundle.l10n.zh-cn.json", "utf8")));
