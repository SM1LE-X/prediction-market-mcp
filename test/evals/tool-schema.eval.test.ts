import { describe, expect, test } from "bun:test";
import worker from "../../src/worker.js";
import { TOOL_NAMES } from "../../src/tools/register.js";

describe("eval: MCP tool schema & token-budget audit", () => {
  test("every single tool exposes outputSchema, readOnlyHint annotation, and lean description", async () => {
    const req = new Request("https://mcp.local/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });

    const resp = await worker.fetch(req);
    expect(resp.status).toBe(200);
    const payload = (await resp.json()) as {
      result: {
        tools: Array<{
          name: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          outputSchema?: Record<string, unknown>;
          annotations?: { readOnlyHint?: boolean };
        }>;
      };
    };

    const tools = payload.result.tools;
    expect(tools).toHaveLength(TOOL_NAMES.length);

    for (const tool of tools) {
      expect(tool.outputSchema, `${tool.name} missing outputSchema`).toBeDefined();
      expect(tool.outputSchema?.type).toBe("object");
      expect(tool.inputSchema?.type).toBe("object");
      expect(tool.annotations?.readOnlyHint, `${tool.name} missing readOnlyHint`).toBe(true);
      expect((tool.description ?? "").length).toBeGreaterThan(20);
      expect((tool.description ?? "").length).toBeLessThanOrEqual(260);
    }
  });
});
