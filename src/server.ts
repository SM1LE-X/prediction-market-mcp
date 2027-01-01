import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerPrompts } from "./prompts/register.js";
import { registerResources } from "./resources/register.js";
import { registerTools } from "./tools/register.js";
import { VenueService } from "./venues/index.js";

export const SERVER_NAME = "prediction-market-mcp";
export const SERVER_VERSION = "1.0.0";

export interface CreateServerOptions {
  venues?: VenueService;
}

export function createPredictionMarketServer(options: CreateServerOptions = {}): {
  server: McpServer;
  venues: VenueService;
} {
  const venues = options.venues ?? new VenueService();

  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  );

  registerTools(server, venues);
  registerResources(server, venues);
  registerPrompts(server);

  return { server, venues };
}
