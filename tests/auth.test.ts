import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import { openDatabase } from "../src/db/client.js";

function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

function extractHiddenInput(html: string, name: string): string {
  const re = new RegExp(`name="${name}" value="([^"]+)"`);
  const match = html.match(re);
  if (!match) throw new Error(`Missing hidden input ${name}`);
  return match[1];
}

describe("OAuth 2.1 + Bearer auth and restart persistence", () => {
  it("completes DCR + PKCE + passphrase login, persists tokens across restarts, and supports Bearer fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pl-mcp-auth-"));
    const dbPath = path.join(tmpDir, "library.db");
    const ownerPassphrase = "super-secret-owner-passphrase";
    const ownerHash = hashPassword(ownerPassphrase);
    const staticBearer = "dev-static-token-123";

    const startInstance = async () => {
      const db = openDatabase(dbPath);
      const serverHolder: { baseUrl: string } = { baseUrl: "" };
      // First reserve a port or build app after binding
      const placeholderApp = createApp({
        config: {
          port: 0,
          sqlitePath: dbPath,
          publicBaseUrl: "http://127.0.0.1:1",
          apiBearerToken: staticBearer,
          ownerPasswordHash: ownerHash,
          googleBooksApiKey: null,
        },
        db,
      });
      const srv = placeholderApp.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => srv.once("listening", resolve));
      const { port } = srv.address() as AddressInfo;
      srv.close();

      // Re-create with exact localhost issuerUrl on that port
      serverHolder.baseUrl = `http://127.0.0.1:${port}`;
      const app = createApp({
        config: {
          port,
          sqlitePath: dbPath,
          publicBaseUrl: serverHolder.baseUrl,
          apiBearerToken: staticBearer,
          ownerPasswordHash: ownerHash,
          googleBooksApiKey: null,
        },
        db,
      });
      const httpServer = app.listen(port, "127.0.0.1");
      await new Promise<void>((resolve) => httpServer.once("listening", resolve));

      return {
        baseUrl: serverHolder.baseUrl,
        async close() {
          await new Promise<void>((resolve) => httpServer.close(() => resolve()));
          db.close();
        },
      };
    };

    const inst1 = await startInstance();
    let accessToken = "";
    let refreshToken = "";
    let clientId = "";

    try {
      // 1. Discovery metadata
      const asMetaRes = await fetch(`${inst1.baseUrl}/.well-known/oauth-authorization-server`);
      expect(asMetaRes.status).toBe(200);
      const asMeta = (await asMetaRes.json()) as Record<string, unknown>;
      expect(asMeta.registration_endpoint).toBe(`${inst1.baseUrl}/register`);

      const prMetaRes = await fetch(`${inst1.baseUrl}/.well-known/oauth-protected-resource/mcp`);
      expect(prMetaRes.status).toBe(200);

      // 2. Unauthenticated /mcp returns 401 with WWW-Authenticate resource_metadata
      const unauth = await fetch(`${inst1.baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect(unauth.status).toBe(401);
      expect(unauth.headers.get("www-authenticate")).toContain("oauth-protected-resource/mcp");

      // 3. Static Bearer token works immediately
      const bearerRes = await fetch(`${inst1.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${staticBearer}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect(bearerRes.status).toBe(200);

      // 4. Dynamic Client Registration
      const regRes = await fetch(`${inst1.baseUrl}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Test MCP Client",
          redirect_uris: ["http://127.0.0.1:9999/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      });
      expect(regRes.status).toBe(201);
      const regData = (await regRes.json()) as { client_id: string };
      clientId = regData.client_id;

      // 5. Authorize with PKCE S256
      const verifier = crypto.randomBytes(32).toString("base64url");
      const challenge = pkceChallenge(verifier);
      const authUrl = new URL(`${inst1.baseUrl}/authorize`);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("redirect_uri", "http://127.0.0.1:9999/callback");
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("scope", "library");
      authUrl.searchParams.set("state", "xyz123");

      const consentPageRes = await fetch(authUrl);
      expect(consentPageRes.status).toBe(200);
      expect(consentPageRes.headers.get("content-security-policy")).not.toContain("form-action");
      const html = await consentPageRes.text();
      const txId = extractHiddenInput(html, "tx_id");
      const csrfToken = extractHiddenInput(html, "csrf_token");

      // 6. Wrong passphrase fails with 401
      const wrongRes = await fetch(`${inst1.baseUrl}/oauth/consent`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          tx_id: txId,
          csrf_token: csrfToken,
          action: "approve",
          passphrase: "wrong-password",
        }),
        redirect: "manual",
      });
      expect(wrongRes.status).toBe(401);

      // 7. Correct passphrase redirects with authorization code
      const approveRes = await fetch(`${inst1.baseUrl}/oauth/consent`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          tx_id: txId,
          csrf_token: csrfToken,
          action: "approve",
          passphrase: ownerPassphrase,
        }),
        redirect: "manual",
      });
      expect(approveRes.status).toBe(302);
      const location = new URL(approveRes.headers.get("location")!);
      expect(location.searchParams.get("state")).toBe("xyz123");
      const code = location.searchParams.get("code")!;
      expect(code).toBeTruthy();

      // 8. Exchange code + PKCE verifier for tokens
      const tokenRes = await fetch(`${inst1.baseUrl}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          redirect_uri: "http://127.0.0.1:9999/callback",
          code_verifier: verifier,
        }),
      });
      expect(tokenRes.status).toBe(200);
      const tokenData = (await tokenRes.json()) as {
        access_token: string;
        refresh_token: string;
      };
      accessToken = tokenData.access_token;
      refreshToken = tokenData.refresh_token;
      expect(accessToken).toMatch(/^pl_at_/);
      expect(refreshToken).toMatch(/^pl_rt_/);
    } finally {
      await inst1.close();
    }

    // 9. Restart server using same SQLite DB: existing access token & refresh token must still work!
    const inst2 = await startInstance();
    try {
      const mcpRes = await fetch(`${inst2.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(mcpRes.status).toBe(200);

      // Refresh token rotation
      const refreshRes = await fetch(`${inst2.baseUrl}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        }),
      });
      expect(refreshRes.status).toBe(200);
      const rotated = (await refreshRes.json()) as {
        access_token: string;
        refresh_token: string;
      };
      expect(rotated.access_token).not.toBe(accessToken);
      expect(rotated.refresh_token).not.toBe(refreshToken);

      // Reusing old refresh token must fail
      const reuseRes = await fetch(`${inst2.baseUrl}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        }),
      });
      expect(reuseRes.status).toBe(400);
    } finally {
      await inst2.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
