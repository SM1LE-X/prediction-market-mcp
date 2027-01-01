export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function parseLevel(raw: string | undefined): LogLevel {
  const normalized = (raw ?? "info").toLowerCase();
  if (
    normalized === "debug" ||
    normalized === "info" ||
    normalized === "warn" ||
    normalized === "error" ||
    normalized === "silent"
  ) {
    return normalized;
  }
  return "info";
}

export class Logger {
  private readonly level: LogLevel;
  private readonly component: string;

  constructor(component = "prediction-market-mcp", level?: LogLevel) {
    this.component = component;
    this.level = level ?? parseLevel(process.env.LOG_LEVEL);
  }

  private write(level: Exclude<LogLevel, "silent">, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[this.level]) return;
    const payload = {
      ts: new Date().toISOString(),
      level,
      component: this.component,
      msg,
      ...(fields ? fields : {}),
    };
    // CRITICAL: Always write exclusively to stderr so stdio MCP JSON-RPC stdout stays 100% clean.
    process.stderr.write(JSON.stringify(payload) + "\n");
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.write("debug", msg, fields);
  }

  info(msg: string, fields?: Record<string, unknown>): void {
    this.write("info", msg, fields);
  }

  warn(msg: string, fields?: Record<string, unknown>): void {
    this.write("warn", msg, fields);
  }

  error(msg: string, fields?: Record<string, unknown>): void {
    this.write("error", msg, fields);
  }
}

export const logger = new Logger();
