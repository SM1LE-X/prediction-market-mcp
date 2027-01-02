#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { computeExecutableEdge } from "./lib/fees.js";
import { captureLiveSnapshot } from "./snapshotter/index.js";
import { logger } from "./lib/logger.js";
import { createPredictionMarketServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { startHttpServer } from "./transports/http.js";
import { VenueService } from "./venues/index.js";

type InitTarget = "cursor" | "claude" | "windsurf" | "http";

interface CliConfig {
  mode: "stdio" | "http" | "doctor" | "demo" | "init" | "snapshot";
  outPath?: string;
  snapshotLimit: number;
  port: number;
  hostname: string;
  initTarget: InitTarget;
  writeConfig: boolean;
  showHelp: boolean;
  showVersion: boolean;
}

function runtimeLabel(): string {
  const bunVer = (globalThis as { Bun?: { version?: string } }).Bun?.version;
  return bunVer ? `Bun ${bunVer}` : `Node ${process.versions.node}`;
}

function parseArgs(argv: string[]): CliConfig {
  let mode: CliConfig["mode"] =
    process.env.MCP_TRANSPORT?.toLowerCase() === "http" ? "http" : "stdio";
  let port = Number(process.env.PORT ?? "3000");
  let hostname = process.env.HOST ?? "0.0.0.0";
  let initTarget: InitTarget = "cursor";
  let writeConfig = false;
  let showHelp = false;
  let showVersion = false;
  let outPath: string | undefined;
  let snapshotLimit = 5;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--http") mode = "http";
    else if (arg === "--stdio") mode = "stdio";
    else if (arg === "--doctor" || arg === "doctor") mode = "doctor";
    else if (arg === "--demo" || arg === "demo") mode = "demo";
    else if (arg === "--snapshot" || arg === "snapshot") mode = "snapshot";
    else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next) throw new Error("Missing value for --out");
      outPath = next;
      i += 1;
    } else if (arg === "--limit") {
      const next = argv[i + 1];
      if (!next || !Number.isInteger(Number(next)) || Number(next) < 1) {
        throw new Error(`Invalid --limit value: "${next ?? ""}"`);
      }
      snapshotLimit = Number(next);
      i += 1;
    }
    else if (arg === "--init" || arg === "init") {
      mode = "init";
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        const lower = next.toLowerCase();
        if (lower === "cursor" || lower === "claude" || lower === "windsurf" || lower === "http") {
          initTarget = lower;
          i += 1;
        } else {
          throw new Error(`Unknown --init target "${next}". Expected: cursor | claude | windsurf | http`);
        }
      }
    } else if (arg === "--write") writeConfig = true;
    else if (arg === "--port" || arg === "-p") {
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
    } else if (arg === "--help" || arg === "-h") showHelp = true;
    else if (arg === "--version" || arg === "-v") showVersion = true;
    else {
      throw new Error(`Unknown argument: "${arg}". Run with --help for usage.`);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${process.env.PORT ?? port}"`);
  }

  return { mode, port, hostname, initTarget, writeConfig, showHelp, showVersion, outPath, snapshotLimit };
}

function printHelp(): void {
  process.stdout.write(
    [
      `@sm1le-x/${SERVER_NAME} v${SERVER_VERSION} (${runtimeLabel()})`,
      "",
      "Usage:",
      "  prediction-market-mcp                        Start MCP server over stdio (default)",
      "  prediction-market-mcp --http [--port 3000]   Start stateless Streamable HTTP server",
      "  prediction-market-mcp --doctor               Check live connectivity across all 4 venues",
      "  prediction-market-mcp --demo                 Live 4-venue scan + CLOB executable-edge demo",
  "  prediction-market-mcp --snapshot [--out f]   Capture point-in-time L2 & resolution NDJSON tape",
      "  prediction-market-mcp --init [target]        Print MCP config (cursor | claude | windsurf | http)",
      "",
      "Options:",
      "  -p, --port <number>   HTTP listen port (default: 3000 or $PORT)",
      "  --host <address>      HTTP bind host (default: 0.0.0.0 or $HOST)",
      "  --write               With --init cursor, write .cursor/mcp.json",
      "  -v, --version         Print version",
      "  -h, --help            Show this help",
      "",
    ].join("\n")
  );
}

async function runDoctor(): Promise<number> {
  const svc = new VenueService();
  const t0 = performance.now();
  const { venues } = await svc.getStatus();
  const totalMs = Math.round(performance.now() - t0);

  const lines = [
    `@sm1le-x/${SERVER_NAME} v${SERVER_VERSION} — doctor (${runtimeLabel()})`,
    "─".repeat(74),
  ];

  let allOk = true;
  for (const v of venues) {
    if (!v.ok) allOk = false;
    const badge = v.ok ? "OK  " : "FAIL";
    const name = v.venue.padEnd(11);
    const role = (v.role === "real_money" ? v.currency : "PLAY-MONEY").padEnd(10);
    const lat = `${v.latencyMs}ms`.padStart(6);
    lines.push(`  [${badge}] ${name} ${role} ${lat}  ${v.ok ? v.endpoint : v.error}`);
  }
  lines.push("─".repeat(74));
  lines.push(`  Result: ${allOk ? "All 4 live venues healthy (3 real-money + 1 sentiment)" : "One or more venues degraded"} (${totalMs}ms)`);
  process.stdout.write(lines.join("\n") + "\n");
  return allOk ? 0 : 1;
}

async function runDemo(): Promise<number> {
  const svc = new VenueService();
  const t0 = performance.now();

  process.stdout.write(`@sm1le-x/${SERVER_NAME} v${SERVER_VERSION} — live 4-venue showcase (${runtimeLabel()})\n`);
  process.stdout.write("─".repeat(78) + "\n");

  const scan = await svc.scanOpportunities({ limit: 3 });
  process.stdout.write(
    `Scanned ${scan.marketsScanned} live markets (Polymarket · Kalshi · Limitless · Manifold) in ${Math.round(performance.now() - t0)}ms\n\n`
  );

  process.stdout.write("1. Tightest Real-Money Spreads:\n");
  for (const m of scan.tightestSpreads.slice(0, 3)) {
    const q = m.question.length > 50 ? m.question.slice(0, 47) + "..." : m.question;
    process.stdout.write(
      `   [${m.venue.padEnd(10)}] ${(m.yesPrice * 100).toFixed(1).padStart(5)}c | ${String(m.spreadBps).padStart(3)} bps | 24h $${Math.round(m.volume24h).toLocaleString().padStart(9)} | ${q}\n`
    );
  }

  const pick = scan.tightestSpreads.find((m) => m.venue === "polymarket");
  if (pick) {
    const book = await svc.getOrderbook("polymarket", pick.id, "yes");
    const hypotheticalFair = Math.min(0.95, (book.bestAsk ?? pick.yesPrice) + 0.03);
    const edge = computeExecutableEdge({
      venue: "polymarket",
      marketId: pick.id,
      category: "Politics",
      side: "buy_yes",
      asks: book.asks,
      fairProbability: hypotheticalFair,
      usdSize: 2500,
    });
    process.stdout.write(`\n2. Live Executable-Edge Check (polymarket #${pick.id}, $2,500 clip @ +300 bps thesis):\n`);
    process.stdout.write(
      `   Best Bid/Ask: ${book.bestBid ?? "-"} / ${book.bestAsk ?? "-"} | Microprice: ${book.microstructure.microprice ?? "-"} | $1k Eff Spread: ${book.microstructure.effectiveSpread1kBps ?? "-"} bps\n`
    );
    process.stdout.write(
      `   VWAP: ${edge.vwapFill} | Slippage: +${edge.slippageBps} bps | Fee: $${edge.feeUsd} (${edge.feeBps} bps) | Net Edge: +${edge.netEdgeAfterFeesAndSlippageBps} bps | Max Depth: $${edge.maxExecutableUsd}\n`
    );
  }

  if (scan.dutchBookAnomalies.length > 0) {
    process.stdout.write("\n3. Multi-Outcome Polymarket negRisk Anomalies:\n");
    for (const d of scan.dutchBookAnomalies.slice(0, 3)) {
      const sign = d.deviationBps > 0 ? "+" : "";
      process.stdout.write(
        `   ${d.title.slice(0, 44).padEnd(44)} | ${String(d.outcomeCount).padStart(2)} legs | sumYes=${d.sumYesPrices.toFixed(3)} (${sign}${d.deviationBps} bps)\n`
      );
    }
  }

  process.stdout.write("─".repeat(78) + "\n");
  process.stdout.write("14 MCP tools ready. Run `--init cursor` or `npx wrangler deploy` for Cloudflare Workers.\n");
  return 0;
}

function runInit(target: InitTarget, writeFlag: boolean): number {
  const selfPath = fileURLToPath(import.meta.url);
  const cliEntry = selfPath.endsWith(".ts")
    ? resolve(dirname(selfPath), "../dist/cli.js")
    : resolve(selfPath);

  const configObj =
    target === "http"
      ? {
          mcpServers: {
            "prediction-market": { url: "http://127.0.0.1:3000/mcp" },
          },
        }
      : {
          mcpServers: {
            "prediction-market": {
              command: "node",
              args: [cliEntry],
              env: { LOG_LEVEL: "warn" },
            },
          },
        };

  const json = JSON.stringify(configObj, null, 2) + "\n";

  if (writeFlag && target === "cursor") {
    const outPath = resolve(process.cwd(), ".cursor/mcp.json");
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, json, "utf8");
    process.stdout.write(`Wrote Cursor MCP config to ${outPath}\n`);
    return 0;
  }

  const targetHint: Record<InitTarget, string> = {
    cursor: "# Save to .cursor/mcp.json (or pass --write)",
    claude: "# Add to claude_desktop_config.json",
    windsurf: "# Add to ~/.codeium/windsurf/mcp_config.json",
    http: "# Start server with `--http --port 3000`, then use:",
  };
  process.stdout.write(`${targetHint[target]}\n${json}`);
  return 0;
}


async function runSnapshot(outPath?: string, orderbookLimit = 5): Promise<number> {
  const venues = new VenueService();
  const t0 = Date.now();
  process.stdout.write(`Capturing live point-in-time L2 & resolution tape across Polymarket, Kalshi, Limitless...\n`);
  const bundle = await captureLiveSnapshot(venues, { perVenueLimit: 15, orderbookLimit });
  const dateStamp = bundle.capturedAt.slice(0, 10);
  const target = resolve(outPath ?? `./snapshots/tape-${dateStamp}.ndjson`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bundle.ndjson, "utf8");
  const elapsed = Date.now() - t0;

  process.stdout.write(
    [
      `Captured in ${elapsed}ms -> ${target}`,
      `  Markets scanned:   ${bundle.stats.marketsScanned}`,
      `  Canonical events:  ${bundle.stats.canonicalEventsCount}`,
      `  L2 books captured: ${bundle.stats.l2BooksCaptured} (${bundle.stats.venuesCaptured.join(", ") || "none"})`,
      `  Matched pairs:     ${bundle.stats.matchedPairsCount}`,
      `  NDJSON bytes:      ${Buffer.byteLength(bundle.ndjson, "utf8")}`,
    ].join("\n") + "\n"
  );
  if (bundle.stats.warnings.length > 0) {
    process.stdout.write(`  Warnings:          ${bundle.stats.warnings.join(" | ")}\n`);
  }
  return bundle.stats.l2BooksCaptured > 0 ? 0 : 1;
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));

  if (config.showVersion) {
    process.stdout.write(`@sm1le-x/${SERVER_NAME} ${SERVER_VERSION}\n`);
    process.exit(0);
  }
  if (config.showHelp) {
    printHelp();
    process.exit(0);
  }
  if (config.mode === "doctor") process.exit(await runDoctor());
  if (config.mode === "demo") process.exit(await runDemo());
  if (config.mode === "snapshot") process.exit(await runSnapshot(config.outPath, config.snapshotLimit));
  if (config.mode === "init") process.exit(runInit(config.initTarget, config.writeConfig));

  if (config.mode === "http") {
    const running = await startHttpServer({ port: config.port, hostname: config.hostname });
    const shutdown = async (signal: string) => {
      logger.info("shutdown_signal", { signal });
      await running.stop();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    return;
  }

  const { server } = createPredictionMarketServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("stdio_server_started", { name: SERVER_NAME, version: SERVER_VERSION, runtime: runtimeLabel() });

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
  logger.error("fatal_startup_error", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
