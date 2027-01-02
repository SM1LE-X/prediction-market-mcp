import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { logger } from "../lib/logger.js";
import { SERVER_VERSION } from "../server.js";
import { VenueService } from "../venues/index.js";
import { createStatelessWebHandler } from "./web-handler.js";

export interface HttpTransportOptions {
  port: number;
  hostname?: string;
  venues?: VenueService;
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
    if (chunks.length > 0) body = Buffer.concat(chunks);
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
  const venues = options.venues ?? new VenueService();
  const handleWebRequest = createStatelessWebHandler(venues);
  const hostname = options.hostname ?? "0.0.0.0";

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
    mode: "stateless",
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
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      logger.info("http_server_stopped");
    },
  };
}
