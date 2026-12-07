export type AnalysisEngine = "clangd" | "microsoft" | "builtin";

export class InvalidAnalysisEngineError extends Error {
  readonly value: string;
  constructor(value: unknown) {
    const label = (typeof value === "string" ? JSON.stringify(value) : String(value)).slice(0, 256);
    super(`Unsupported cInsight.engine: ${label}. Expected clangd, microsoft or builtin.`);
    this.name = "InvalidAnalysisEngineError";
    this.value = label;
  }
}

export function parseAnalysisEngine(value: unknown): AnalysisEngine {
  if (value === "clangd" || value === "microsoft" || value === "builtin") return value;
  throw new InvalidAnalysisEngineError(value);
}
