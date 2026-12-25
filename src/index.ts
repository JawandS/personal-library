import crypto from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig } from "./config.js";
import { openDatabase, getHealthSnapshot } from "./db/client.js";
import { createMcpServer } from "./mcp/server.js";

const config = loadConfig();
const db = openDatabase(config.sqlitePath);

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireMcpAuth(req: Request, res: Response, next: NextFunction): void {
  if (!config.apiBearerToken) {
    res.status(503).json({
      error: "auth_not_configured",
      message:
        "MCP endpoint is locked until authentication is configured (set API_BEARER_TOKEN or OAuth 2.1).",
    });
    return;
  }

  const header = req.header("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match || !timingSafeMatch(match[1], config.apiBearerToken)) {
    res
      .status(401)
      .set("WWW-Authenticate", 'Bearer realm="personal-library-mcp"')
      .json({ error: "unauthorized" });
    return;
  }

  next();
}

app.get("/", (_req, res) => {
  res.json({
    name: "personal-library-mcp",
    version: "0.1.0",
    status: "ok",
    mcp_endpoint: "/mcp",
    health_endpoint: "/health",
  });
});

app.get("/health", (_req, res) => {
  try {
    const health = getHealthSnapshot(db);
    res.json({
      ...health,
      version: "0.1.0",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database health check failed";
    res.status(500).json({ ok: false, error: message });
  }
});

app.post("/mcp", requireMcpAuth, async (req, res) => {
  const server = createMcpServer(db);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP request error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

app.get("/mcp", requireMcpAuth, (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed in stateless mode." },
    id: null,
  });
});

app.delete("/mcp", requireMcpAuth, (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed in stateless mode." },
    id: null,
  });
});

const httpServer = app.listen(config.port, "0.0.0.0", () => {
  console.log(
    `personal-library-mcp listening on http://0.0.0.0:${config.port} (db: ${config.sqlitePath})`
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
