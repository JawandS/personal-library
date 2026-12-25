import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";

const config = loadConfig();
const db = openDatabase(config.sqlitePath);
const app = createApp({ config, db });

const httpServer = app.listen(config.port, "0.0.0.0", () => {
  console.log(
    `personal-library-mcp listening on http://0.0.0.0:${config.port} (db: ${config.sqlitePath}, oauth: ${Boolean(config.publicBaseUrl && config.ownerPasswordHash)})`
  );
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  httpServer.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
