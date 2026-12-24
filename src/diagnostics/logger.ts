import * as path from "node:path";

const priorities = { debug: 0, info: 1, warn: 2, error: 3, off: 4 };
export type LogLevel = keyof typeof priorities;
type Severity = Exclude<LogLevel, "off">;
type Message = string | (() => string);
interface Channel {
  appendLine(line: string): void;
  show?(preserveFocus?: boolean): void;
}
export type Trace = (message: Message) => void;

export function logLevel(value: unknown): LogLevel {
  return typeof value === "string" && Object.hasOwn(priorities, value) ? value as LogLevel : "info";
}

function timestamp(now: Date): string {
  const pad = (n: number, size = 2) => String(n).padStart(size, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

// Exceptions from engines, fs and JSON.parse can include commands, source text or paths.
export function errorKind(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  const { name, code } = error as {name?: unknown; code?: unknown};
  const type = typeof name === "string" && /^(?:[a-zA-Z]{0,40}Error|Canceled|Cancelled)$/.test(name) ? name : "Error";
  return typeof code === "number" || (typeof code === "string" && /^(E[A-Z0-9_]{1,30}|ERR_[A-Z_]{1,38})$/.test(code))
    ? `${type} (${code})` : type;
}

export class InsightLogger {
  private sequence = 0;
  private epoch = 0;
  private readonly external = new Map<string, number>();
  private readonly pending = new Map<string, { timer: NodeJS.Timeout; count: number; message: Message }>();

  constructor(
    private readonly channel: Channel,
    private level: LogLevel = "info",
    private readonly roots: () => readonly string[] = () => [],
  ) {}

  setLevel(value: unknown): void {
    const next = logLevel(value);
    if (next === this.level) return;
    this.level = next;
    this.epoch++;
    for (const item of this.pending.values()) clearTimeout(item.timer);
    this.pending.clear();
  }

  isEnabled(level: Severity): boolean { return priorities[level] >= priorities[this.level]; }
  show(preserveFocus = true): void { this.channel.show?.(preserveFocus); }
  dispose(): void { this.setLevel("off"); this.external.clear(); }

  file(file: string): string {
    const roots = this.roots();
    for (const [i, root] of roots.entries()) {
      const relative = path.relative(root, file);
      if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
        return (roots.length > 1 ? `<root-${i + 1}>/` : "") + (relative.split(path.sep).join("/") || ".");
      }
    }
    const key = path.normalize(file);
    if (!this.external.has(key)) this.external.set(key, this.external.size + 1);
    return `<external-${this.external.get(key)}>`;
  }

  debug(module: string, message: Message): void { this.write("debug", module, message); }
  info(module: string, message: Message): void { this.write("info", module, message); }
  warn(module: string, message: Message, error?: unknown): void { this.write("warn", module, message, undefined, error); }
  error(module: string, message: Message, error?: unknown): void {
    this.write("error", module, message, undefined, error);
  }

  trace(module: string, initial: Message): Trace | undefined {
    if (!this.isEnabled("debug")) return;
    const id = ++this.sequence;
    const epoch = this.epoch;
    const trace = (message: Message) => {
      if (epoch === this.epoch) this.write("debug", module, message, id);
    };
    trace(initial);
    return trace;
  }

  observe<T>(module: string, message: Message, result: Promise<T>, count: (value: T) => number): Promise<T> {
    const trace = this.trace(module, message);
    if (trace) {
      const started = performance.now();
      void result.then(value => trace(() => `completed results=${count(value)} durationMs=${Math.round(performance.now() - started)}`),
        error => trace(() => error?.name === "Canceled" || error?.code === -32800 ? "cancelled" : `failed ${errorKind(error)}`));
    }
    return result;
  }

  // Keys are fixed event kinds, never file names or request bodies.
  compact(module: string, key: string, message: Message): void {
    if (!this.isEnabled("debug")) return;
    const kind = module + ":" + key;
    const current = this.pending.get(kind);
    if (current) { current.count++; current.message = message; return; }
    this.debug(module, message);
    const timer = setTimeout(() => {
      const last = this.pending.get(kind);
      this.pending.delete(kind);
      if (last?.count) this.debug(module, () =>
        `${typeof last.message === "function" ? last.message() : last.message} (additional events=${last.count})`);
    }, 250);
    this.pending.set(kind, {timer, count: 0, message});
  }

  private write(level: Severity, module: string, message: Message, id?: number, error?: unknown): void {
    if (!this.isEnabled(level)) return;
    try {
      if (level === "error" && error && typeof error === "object") {
        const {name, code} = error as {name?: string; code?: number};
        if (name === "Canceled" || name === "CancellationError" || name === "ScheduledRequestCancelledError" || code === -32800) {
          this.debug(module, "Operation cancelled");
          return;
        }
      }
      const text = typeof message === "function" ? message() : message;
      const detail = error === undefined ? "" : ": " + errorKind(error);
      const prefix = `[${timestamp(new Date())}] ${("[" + level.toUpperCase() + "]").padEnd(7)} [${module}]`;
      this.channel.appendLine(`${prefix}${id ? " [#" + id + "]" : ""} ${text.replace(/[\r\n\t]/g, " ")}${detail}`);
    } catch { /* Logging must not change the outcome of the operation. */ }
  }
}

// Services without a channel dependency share the single extension-host logger.
export let logger = new InsightLogger({appendLine() {}}, "off");
export function installLogger(instance: InsightLogger): void { logger = instance; }
