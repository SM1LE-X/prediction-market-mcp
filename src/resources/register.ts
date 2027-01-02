import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VenueId } from "../types.js";
import type { VenueService } from "../venues/index.js";

function isVenueId(value: string): value is VenueId {
  return value === "polymarket" || value === "kalshi" || value === "limitless" || value === "manifold";
}

export function registerResources(server: McpServer, venues: VenueService): void {
  server.registerResource(
    "venues_status",
    "prediction-market://venues/status",
    {
      title: "Prediction Market Venues Status",
      description:
        "Live health, latency (ms), role/currency, and cache stats for Polymarket, Kalshi, Limitless, and Manifold.",
      mimeType: "application/json",
    },
    async (uri) => {
      const status = await venues.getStatus();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ generatedAt: new Date().toISOString(), ...status }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "market_detail",
    new ResourceTemplate("prediction-market://markets/{venue}/{id}", { list: undefined }),
    {
      title: "Live Normalized Market Resource",
      description: "Read normalized market state by URI (venue: polymarket | kalshi | limitless | manifold).",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const venueRaw = String(variables.venue ?? "").toLowerCase();
      const id = String(variables.id ?? "");
      if (!isVenueId(venueRaw)) {
        throw new Error(`Unsupported venue "${venueRaw}". Expected polymarket, kalshi, limitless, or manifold.`);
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
