import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { AppConfig } from "./config.js";
import { getHealthSnapshot, type Db } from "./db/client.js";
import { SqliteOAuthProvider } from "./auth/provider.js";
import { createMcpServer } from "./mcp/server.js";
import { createMetadataClient, type MetadataLookupClient } from "./services/metadata.js";
import { APP_VERSION } from "./version.js";

export interface CreateAppOptions {
  config: AppConfig;
  db: Db;
  metadataClient?: MetadataLookupClient;
}

export function createApp(options: CreateAppOptions): Express {
  const { config, db } = options;
  const metadataClient =
    options.metadataClient ??
    createMetadataClient({ googleBooksApiKey: config.googleBooksApiKey });

  const app = express();
  app.set("trust proxy", 1);

  const issuerUrl = config.publicBaseUrl ? new URL(config.publicBaseUrl) : null;
  const resourceServerUrl = issuerUrl ? new URL("/mcp", issuerUrl) : undefined;
  const oauthEnabled = Boolean(issuerUrl && config.ownerPasswordHash);
  const authConfigured = Boolean(oauthEnabled || config.apiBearerToken);

  const oauthProvider = new SqliteOAuthProvider({
    db,
    ownerPasswordHash: config.ownerPasswordHash,
    apiBearerToken: config.apiBearerToken,
    defaultResourceUrl: resourceServerUrl,
  });

  if (oauthEnabled && issuerUrl && resourceServerUrl) {
    app.use(
      mcpAuthRouter({
        provider: oauthProvider,
        issuerUrl,
        baseUrl: issuerUrl,
        resourceServerUrl,
        scopesSupported: ["library"],
        resourceName: "Personal Library MCP",
      })
    );

    app.post(
      "/oauth/consent",
      express.urlencoded({ extended: false }),
      oauthProvider.handleConsentPost
    );
  }

  app.use(express.json({ limit: "1mb" }));

  const authMiddleware = authConfigured
    ? requireBearerAuth({
        verifier: oauthProvider,
        resourceMetadataUrl:
          oauthEnabled && resourceServerUrl
            ? getOAuthProtectedResourceMetadataUrl(resourceServerUrl)
            : undefined,
      })
    : (_req: Request, res: Response, _next: NextFunction) => {
        res.status(503).json({
          error: "auth_not_configured",
          message:
            "MCP endpoint is locked until auth is configured (set OWNER_PASSWORD_HASH + PUBLIC_BASE_URL for OAuth 2.1, or API_BEARER_TOKEN).",
        });
      };

  app.get("/", (_req, res) => {
    res.json({
      name: "personal-library-mcp",
      version: APP_VERSION,
      status: "ok",
      mcp_endpoint: "/mcp",
      health_endpoint: "/health",
      auth: {
        oauth2_enabled: oauthEnabled,
        bearer_fallback_enabled: Boolean(config.apiBearerToken),
      },
    });
  });

  app.get("/health", (_req, res) => {
    try {
      const health = getHealthSnapshot(db);
      res.json({
        ...health,
        version: APP_VERSION,
        oauth2_enabled: oauthEnabled,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Database health check failed";
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.post("/mcp", authMiddleware, async (req, res) => {
    const server = createMcpServer({ db, metadataClient });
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

  app.get("/mcp", authMiddleware, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed in stateless mode." },
      id: null,
    });
  });

  app.delete("/mcp", authMiddleware, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed in stateless mode." },
      id: null,
    });
  });

  return app;
}
