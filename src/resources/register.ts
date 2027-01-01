import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VenueService } from "../venues/index.js";

export function registerResources(server: McpServer, venues: VenueService): void {
  server.registerResource(
    "venues_status",
    "prediction-market://venues/status",
    {
      title: "Prediction Market Venues Status",
      description: "Live health check, upstream latency (ms), and in-memory cache statistics for Polymarket and Kalshi.",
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
}
