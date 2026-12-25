import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { createMcpServer } from "./mcp/server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.sqlitePath);
  const server = createMcpServer({ db });
  const transport = new StdioServerTransport();

  await server.connect(transport);

  const cleanup = () => {
    void server.close();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

void main();
