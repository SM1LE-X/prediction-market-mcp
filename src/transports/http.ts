import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { logger } from "../lib/logger.js";
import { createPredictionMarketServer, SERVER_NAME, SERVER_VERSION } from "../server.js";
import { TOOL_NAMES } from "../tools/register.js";
import { VenueService } from "../venues/index.js";

export interface HttpTransportOptions {
  port: number;
  hostname?: string;
  venues?: VenueService;
}

interface SessionRecord {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  createdAt: number;
}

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

async function nodeReqToWebRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", origin);
  const headers = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const v of val) headers.append(key, v);
    } else {
      headers.set(key, val);
    }
  }

  let body: Buffer | undefined;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    if (chunks.length > 0) {
      body = Buffer.concat(chunks);
    }
  }

  return new Request(url.toString(), {
    method,
    headers,
    ...(body ? { body: new Uint8Array(body) } : {}),
  });
}

async function writeWebResponseToNode(webRes: Response, res: ServerResponse): Promise<void> {
  const headerObj: Record<string, string> = {};
  webRes.headers.forEach((value, key) => {
    headerObj[key] = value;
  });
  res.writeHead(webRes.status, webRes.statusText, headerObj);

  if (!webRes.body) {
    res.end();
    return;
  }

  const reader = webRes.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) res.write(value);
    }
  } catch {
    // client disconnected mid-stream
  } finally {
    res.end();
  }
}

export interface RunningHttpServer {
  port: number;
  hostname: string;
  url: string;
  stop: () => Promise<void>;
}

export async function startHttpServer(options: HttpTransportOptions): Promise<RunningHttpServer> {
  const startedAt = Date.now();
  const venues = options.venues ?? new VenueService();
  const sessions = new Map<string, SessionRecord>();
  const hostname = options.hostname ?? "0.0.0.0";

  async function handleWebRequest(req: Request): Promise<Response> {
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
            description:
              "Live Prediction-Market & Sports Betting MCP Server (Polymarket, Kalshi, Manifold): orderbook microstructure, sweep slippage, price history, opportunity scanner, de-vig, arb, and correlated portfolio Kelly.",
            repository: "https://github.com/SM1LE-X/prediction-market-mcp",
          },
          transports: {
            streamableHttp: {
              endpoint: `${url.origin}/mcp`,
              methods: ["POST", "GET", "DELETE"],
            },
            stdio: {
              command: "prediction-market-mcp",
            },
          },
          healthEndpoint: `${url.origin}/health`,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          venues: ["polymarket", "kalshi", "manifold"],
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
          runtime: typeof (globalThis as any).Bun !== "undefined" ? `bun/${(globalThis as any).Bun.version}` : `node/${process.versions.node}`,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          activeSessions: sessions.size,
          venues: status.venues,
          caches: status.caches,
        })
      );
    }

    if (url.pathname === "/mcp") {
      const sessionId = req.headers.get("mcp-session-id");

      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) {
          return withCors(
            Response.json(
              {
                jsonrpc: "2.0",
                error: { code: -32001, message: `Unknown or expired MCP session: ${sessionId}` },
                id: null,
              },
              { status: 404 }
            )
          );
        }
        const resp = await existing.transport.handleRequest(req);
        return withCors(resp);
      }

      if (req.method === "POST") {
        const { server } = createPredictionMarketServer({ venues });
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (newSessionId) => {
            sessions.set(newSessionId, { server, transport, createdAt: Date.now() });
            logger.info("mcp_session_initialized", { sessionId: newSessionId, activeSessions: sessions.size });
          },
          onsessionclosed: (closedSessionId) => {
            sessions.delete(closedSessionId);
            logger.info("mcp_session_closed", { sessionId: closedSessionId, activeSessions: sessions.size });
          },
        });

        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
        };

        await server.connect(transport);
        const resp = await transport.handleRequest(req);
        return withCors(resp);
      }

      return withCors(
        Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Bad Request: missing mcp-session-id header for non-POST request" },
            id: null,
          },
          { status: 400 }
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
  }

  const httpServer = createServer((req, res) => {
    const hostHeader = req.headers.host ?? `127.0.0.1:${options.port}`;
    const origin = `http://${hostHeader}`;
    nodeReqToWebRequest(req, origin)
      .then((webReq) => handleWebRequest(webReq))
      .then((webRes) => writeWebResponseToNode(webRes, res))
      .catch((err) => {
        logger.error("http_request_error", { error: err instanceof Error ? err.message : String(err) });
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Internal Server Error" }));
        } else {
          res.end();
        }
      });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, hostname, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const addr = httpServer.address() as AddressInfo;
  const actualPort = addr.port;
  const displayHost = hostname === "0.0.0.0" ? "127.0.0.1" : hostname;
  const baseUrl = `http://${displayHost}:${actualPort}`;

  logger.info("http_server_started", {
    url: `${baseUrl}/mcp`,
    health: `${baseUrl}/health`,
    serverCard: `${baseUrl}/.well-known/mcp/server-card.json`,
    version: SERVER_VERSION,
  });

  return {
    port: actualPort,
    hostname,
    url: `${baseUrl}/mcp`,
    stop: async () => {
      for (const [sid, record] of sessions.entries()) {
        try {
          await record.transport.close();
          await record.server.close();
        } catch {
          // ignore cleanup errors
        }
        sessions.delete(sid);
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      logger.info("http_server_stopped");
    },
  };
}
