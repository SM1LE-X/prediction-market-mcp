import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createPredictionMarketServer, SERVER_NAME, SERVER_VERSION } from "../server.js";
import { TOOL_NAMES } from "../tools/register.js";
import { VenueService } from "../venues/index.js";

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, mcp-session-id, mcp-protocol-version, Last-Event-ID",
    "Access-Control-Expose-Headers": "mcp-session-id",
  };
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders())) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function detectRuntime(): string {
  const g = globalThis as { Bun?: { version?: string }; caches?: unknown; process?: { versions?: { node?: string } } };
  if (g.Bun?.version) return `bun/${g.Bun.version}`;
  if (g.process?.versions?.node) return `node/${g.process.versions.node}`;
  return "cloudflare-workers";
}

/**
 * Stateless Web-Standards MCP HTTP handler.
 * Works identically on Cloudflare Workers, Node.js 20+, and Bun with zero sticky sessions.
 */
export function createStatelessWebHandler(venues: VenueService = new VenueService()): (req: Request) => Promise<Response> {
  const startedAt = Date.now();

  return async function handleWebRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/.well-known/mcp/server-card.json" && req.method === "GET") {
      return withCors(
        Response.json({
          schemaVersion: "2027-01",
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
            package: "@sm1le-x/prediction-market-mcp",
            registryName: "io.github.SM1LE-X/prediction-market-mcp",
            description:
              "Live Prediction-Market & Sports Betting MCP Server (Polymarket, Kalshi, Limitless, Manifold): exact venue fee curves, executable net edge, entity-based contract matching, Polymarket whale flow, CLOB microstructure, de-vig, arb, and correlated portfolio Kelly.",
            repository: "https://github.com/SM1LE-X/prediction-market-mcp",
          },
          transports: {
            streamableHttp: {
              mode: "stateless",
              endpoint: `${url.origin}/mcp`,
              methods: ["POST", "GET", "DELETE"],
            },
            stdio: {
              command: "npx",
              args: ["-y", "@sm1le-x/prediction-market-mcp"],
            },
          },
          healthEndpoint: `${url.origin}/health`,
          capabilities: {
            tools: { listChanged: false, outputSchema: true },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          venues: {
            realMoney: ["polymarket", "kalshi", "limitless"],
            sentimentOnly: ["manifold"],
          },
          tools: [...TOOL_NAMES],
          resources: [
            "prediction-market://venues/status",
            "prediction-market://markets/{venue}/{id}",
          ],
          prompts: ["find_edge", "analyze_market_liquidity", "audit_resolution_risk"],
        })
      );
    }

    if (url.pathname === "/health" && req.method === "GET") {
      const status = await venues.getStatus();
      return withCors(
        Response.json({
          status: "ok",
          name: SERVER_NAME,
          version: SERVER_VERSION,
          mode: "stateless",
          runtime: detectRuntime(),
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          venues: status.venues,
          caches: status.caches,
        })
      );
    }

    if (url.pathname === "/mcp") {
      if (req.method === "POST") {
        // Stateless per-request McpServer + WebStandardStreamableHTTPServerTransport
        const { server } = createPredictionMarketServer({ venues });
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await server.connect(transport);
        try {
          const resp = await transport.handleRequest(req);
          return withCors(resp);
        } finally {
          await transport.close().catch(() => {});
          await server.close().catch(() => {});
        }
      }

      if (req.method === "DELETE") {
        return withCors(new Response(null, { status: 204 }));
      }

      return withCors(
        Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Stateless MCP endpoint accepts POST JSON-RPC requests on /mcp." },
            id: null,
          },
          { status: 405 }
        )
      );
    }

    return withCors(
      Response.json(
        {
          error: "Not Found",
          endpoints: {
            mcp: "/mcp",
            health: "/health",
            serverCard: "/.well-known/mcp/server-card.json",
          },
        },
        { status: 404 }
      )
    );
  };
}
