#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { logger } from "./lib/logger.js";
import { createPredictionMarketServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { startHttpServer } from "./transports/http.js";

interface CliConfig {
  mode: "stdio" | "http";
  port: number;
  hostname: string;
  showHelp: boolean;
  showVersion: boolean;
}

function parseArgs(argv: string[]): CliConfig {
  let mode: "stdio" | "http" =
    process.env.MCP_TRANSPORT?.toLowerCase() === "http" ? "http" : "stdio";
  let port = Number(process.env.PORT ?? "3000");
  let hostname = process.env.HOST ?? "0.0.0.0";
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--http") {
      mode = "http";
    } else if (arg === "--stdio") {
      mode = "stdio";
    } else if (arg === "--port" || arg === "-p") {
      const next = argv[i + 1];
      if (!next || !Number.isInteger(Number(next)) || Number(next) < 0 || Number(next) > 65535) {
        throw new Error(`Invalid --port value: "${next ?? ""}"`);
      }
      port = Number(next);
      i += 1;
    } else if (arg === "--host") {
      const next = argv[i + 1];
      if (!next) throw new Error("Missing value for --host");
      hostname = next;
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      showHelp = true;
    } else if (arg === "--version" || arg === "-v") {
      showVersion = true;
    }
  }

  return { mode, port, hostname, showHelp, showVersion };
}

function printHelp(): void {
  process.stderr.write(
    [
      `${SERVER_NAME} v${SERVER_VERSION}`,
      "",
      "Usage:",
      "  prediction-market-mcp                 Start over stdio (default for Cursor / Claude Desktop)",
      "  prediction-market-mcp --http [opts]   Start Streamable HTTP server (/mcp + /health)",
      "",
      "Options:",
      "  --http                Run Streamable HTTP transport instead of stdio",
      "  --stdio               Run stdio transport (default)",
      "  -p, --port <number>   HTTP listen port (default: 3000 or $PORT)",
      "  --host <address>      HTTP bind host (default: 0.0.0.0 or $HOST)",
      "  -v, --version         Print version",
      "  -h, --help            Show this help",
      "",
      "Environment:",
      "  MCP_TRANSPORT=http    Alternative way to enable HTTP mode",
      "  LOG_LEVEL=debug|info|warn|error|silent (logs always write to stderr)",
      "",
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));

  if (config.showVersion) {
    process.stderr.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
    process.exit(0);
  }
  if (config.showHelp) {
    printHelp();
    process.exit(0);
  }

  if (config.mode === "http") {
    const running = startHttpServer({ port: config.port, hostname: config.hostname });
    const shutdown = async (signal: string) => {
      logger.info("shutdown_signal", { signal });
      await running.stop();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    return;
  }

  // Default: stdio transport
  const { server } = createPredictionMarketServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("stdio_server_started", { name: SERVER_NAME, version: SERVER_VERSION });

  const shutdown = async (signal: string) => {
    logger.info("shutdown_signal", { signal });
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error("fatal_startup_error", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
