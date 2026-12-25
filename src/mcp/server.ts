import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Db } from "../db/client.js";
import { getHealthSnapshot } from "../db/client.js";

export function createMcpServer(db: Db): McpServer {
  const server = new McpServer({
    name: "personal-library-mcp",
    version: "0.1.0",
  });

  server.tool(
    "library_status",
    "Check connectivity and basic statistics for your personal library.",
    {},
    async () => {
      const health = getHealthSnapshot(db);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "ready",
                books_count: health.books_count,
                note: "Initial bootstrap deployment. Full library & recommendation tools coming next.",
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return server;
}
