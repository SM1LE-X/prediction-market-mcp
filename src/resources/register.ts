import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VenueId } from "../types.js";
import type { VenueService } from "../venues/index.js";

function isVenueId(value: string): value is VenueId {
  return value === "polymarket" || value === "kalshi" || value === "manifold";
}

export function registerResources(server: McpServer, venues: VenueService): void {
  // Static resource: live status across all 3 venues
  server.registerResource(
    "venues_status",
    "prediction-market://venues/status",
    {
      title: "Prediction Market Venues Status",
      description:
        "Live health check, upstream latency (ms), and in-memory cache statistics for Polymarket, Kalshi, and Manifold.",
      mimeType: "application/json",
    },
    async (uri) => {
      const status = await venues.getStatus();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                generatedAt: new Date().toISOString(),
                ...status,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // Dynamic MCP Resource Template: prediction-market://markets/{venue}/{id}
  server.registerResource(
    "market_detail",
    new ResourceTemplate("prediction-market://markets/{venue}/{id}", { list: undefined }),
    {
      title: "Live Normalized Market Resource",
      description: "Read live normalized market state directly by URI (venue: polymarket | kalshi | manifold).",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const venueRaw = String(variables.venue ?? "").toLowerCase();
      const id = String(variables.id ?? "");
      if (!isVenueId(venueRaw)) {
        throw new Error(`Unsupported venue "${venueRaw}". Expected polymarket, kalshi, or manifold.`);
      }
      const market = await venues.getMarket(venueRaw, id);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(market, null, 2),
          },
        ],
      };
    }
  );
}
