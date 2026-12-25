import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  InvalidGrantError,
  InvalidTokenError,
  ServerError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { Db } from "../db/client.js";
import { renderConsentPage } from "./consentPage.js";
import { sha256Hex, timingSafeStringEqual, verifyPassword } from "./password.js";

const PENDING_AUTH_TTL_SEC = 10 * 60; // 10 minutes
const AUTH_CODE_TTL_SEC = 5 * 60; // 5 minutes
const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const MAX_FAILED_ATTEMPTS = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

interface OAuthClientRow {
  client_id: string;
  metadata_json: string;
}

interface PendingAuthRow {
  tx_id: string;
  csrf_token: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  state: string | null;
  resource: string | null;
  expires_at: number;
}

interface AuthCodeRow {
  code: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  resource: string | null;
  expires_at: number;
}

interface TokenRow {
  token_hash: string;
  token_type: "access" | "refresh";
  client_id: string;
  scope: string;
  resource: string | null;
  expires_at: number;
  revoked: number;
}

export interface SqliteOAuthProviderOptions {
  db: Db;
  ownerPasswordHash: string | null;
  apiBearerToken: string | null;
  defaultResourceUrl?: URL;
}

function nowEpochSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export class SqliteOAuthProvider implements OAuthServerProvider {
  private readonly db: Db;
  private readonly ownerPasswordHash: string | null;
  private readonly apiBearerToken: string | null;
  private readonly defaultResourceUrl?: URL;
  private readonly failedLogins = new Map<string, number[]>();
  private readonly store: OAuthRegisteredClientsStore;

  constructor(options: SqliteOAuthProviderOptions) {
    this.db = options.db;
    this.ownerPasswordHash = options.ownerPasswordHash;
    this.apiBearerToken = options.apiBearerToken;
    this.defaultResourceUrl = options.defaultResourceUrl;

    this.store = {
      getClient: (clientId: string): OAuthClientInformationFull | undefined => {
        const row = this.db
          .prepare("SELECT client_id, metadata_json FROM oauth_clients WHERE client_id = ?")
          .get(clientId) as OAuthClientRow | undefined;
        if (!row) return undefined;
        return JSON.parse(row.metadata_json) as OAuthClientInformationFull;
      },

      registerClient: (
        clientInput: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">
      ): OAuthClientInformationFull => {
        const clientId = `mcp_${crypto.randomBytes(16).toString("base64url")}`;
        const issuedAt = nowEpochSeconds();
        const full: OAuthClientInformationFull = {
          ...clientInput,
          client_id: clientId,
          client_id_issued_at: issuedAt,
        };

        this.db
          .prepare(
            `INSERT INTO oauth_clients (client_id, client_secret, redirect_uris, client_name, metadata_json)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            full.client_id,
            full.client_secret ?? null,
            JSON.stringify(full.redirect_uris),
            full.client_name ?? null,
            JSON.stringify(full)
          );

        return full;
      },
    };
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return this.store;
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    if (!this.ownerPasswordHash) {
      throw new ServerError("OWNER_PASSWORD_HASH is not configured on this server.");
    }

    this.pruneExpired();

    const txId = crypto.randomBytes(24).toString("base64url");
    const csrfToken = crypto.randomBytes(24).toString("base64url");
    const scopeStr = (params.scopes?.length ? params.scopes : ["library"]).join(" ");
    const expiresAt = nowEpochSeconds() + PENDING_AUTH_TTL_SEC;

    this.db
      .prepare(
        `INSERT INTO oauth_pending_auth (
          tx_id, csrf_token, client_id, redirect_uri, code_challenge, scope, state, resource, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        txId,
        csrfToken,
        client.client_id,
        params.redirectUri,
        params.codeChallenge,
        scopeStr,
        params.state ?? null,
        params.resource?.href ?? null,
        expiresAt
      );

    res
      .status(200)
      .type("html")
      .set("Cache-Control", "no-store")
      .set("X-Frame-Options", "DENY")
      .set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
      .send(
        renderConsentPage({
          txId,
          csrfToken,
          clientName: client.client_name ?? client.client_id,
          scopes: scopeStr.split(" ").filter(Boolean),
        })
      );
  }

  handleConsentPost = (req: Request, res: Response): void => {
    res.set("Cache-Control", "no-store");
    res.set("X-Frame-Options", "DENY");
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");

    const body = (req.body ?? {}) as Record<string, unknown>;
    const txId = typeof body.tx_id === "string" ? body.tx_id : "";
    const csrfToken = typeof body.csrf_token === "string" ? body.csrf_token : "";
    const action = typeof body.action === "string" ? body.action : "";
    const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";

    if (!txId || !csrfToken) {
      res.status(400).send("Invalid authorization request.");
      return;
    }

    const pending = this.db
      .prepare("SELECT * FROM oauth_pending_auth WHERE tx_id = ?")
      .get(txId) as PendingAuthRow | undefined;

    if (!pending || pending.expires_at < nowEpochSeconds()) {
      if (pending) {
        this.db.prepare("DELETE FROM oauth_pending_auth WHERE tx_id = ?").run(txId);
      }
      res.status(400).send("Authorization session expired. Please restart login from your MCP client.");
      return;
    }

    if (!timingSafeStringEqual(csrfToken, pending.csrf_token)) {
      res.status(403).send("Invalid CSRF token.");
      return;
    }

    const client = this.store.getClient(pending.client_id) as OAuthClientInformationFull | undefined;
    const clientName = client?.client_name ?? pending.client_id;
    const scopes = pending.scope.split(" ").filter(Boolean);

    if (action === "deny") {
      this.db.prepare("DELETE FROM oauth_pending_auth WHERE tx_id = ?").run(txId);
      const redirect = new URL(pending.redirect_uri);
      redirect.searchParams.set("error", "access_denied");
      redirect.searchParams.set("error_description", "Owner denied authorization.");
      if (pending.state) redirect.searchParams.set("state", pending.state);
      res.redirect(302, redirect.href);
      return;
    }

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (this.isRateLimited(ip)) {
      res.status(429).type("html").send(
        renderConsentPage({
          txId: pending.tx_id,
          csrfToken: pending.csrf_token,
          clientName,
          scopes,
          errorMessage: "Too many failed attempts. Please wait 15 minutes and try again.",
        })
      );
      return;
    }

    if (!this.ownerPasswordHash || !verifyPassword(passphrase, this.ownerPasswordHash)) {
      this.recordFailedAttempt(ip);
      res.status(401).type("html").send(
        renderConsentPage({
          txId: pending.tx_id,
          csrfToken: pending.csrf_token,
          clientName,
          scopes,
          errorMessage: "Incorrect passphrase.",
        })
      );
      return;
    }

    this.failedLogins.delete(ip);
    this.db.prepare("DELETE FROM oauth_pending_auth WHERE tx_id = ?").run(txId);

    const authCode = crypto.randomBytes(32).toString("base64url");
    this.db
      .prepare(
        `INSERT INTO oauth_auth_codes (
          code, client_id, redirect_uri, code_challenge, scope, resource, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        authCode,
        pending.client_id,
        pending.redirect_uri,
        pending.code_challenge,
        pending.scope,
        pending.resource,
        nowEpochSeconds() + AUTH_CODE_TTL_SEC
      );

    const redirect = new URL(pending.redirect_uri);
    redirect.searchParams.set("code", authCode);
    if (pending.state) redirect.searchParams.set("state", pending.state);
    res.redirect(302, redirect.href);
  };

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const row = this.db
      .prepare("SELECT * FROM oauth_auth_codes WHERE code = ?")
      .get(authorizationCode) as AuthCodeRow | undefined;

    if (!row || row.client_id !== client.client_id || row.expires_at < nowEpochSeconds()) {
      throw new InvalidGrantError("Invalid or expired authorization code.");
    }

    return row.code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const row = this.db
      .prepare("SELECT * FROM oauth_auth_codes WHERE code = ?")
      .get(authorizationCode) as AuthCodeRow | undefined;

    if (!row || row.client_id !== client.client_id || row.expires_at < nowEpochSeconds()) {
      throw new InvalidGrantError("Invalid or expired authorization code.");
    }

    if (redirectUri && redirectUri !== row.redirect_uri) {
      throw new InvalidGrantError("redirect_uri does not match authorization request.");
    }

    // One-time use code
    this.db.prepare("DELETE FROM oauth_auth_codes WHERE code = ?").run(authorizationCode);

    const effectiveResource = resource?.href ?? row.resource ?? this.defaultResourceUrl?.href ?? null;
    return this.mintTokenPair(client.client_id, row.scope, effectiveResource);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const tokenHash = sha256Hex(refreshToken);
    const row = this.db
      .prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND token_type = 'refresh'")
      .get(tokenHash) as TokenRow | undefined;

    if (!row || row.client_id !== client.client_id || row.revoked === 1 || row.expires_at < nowEpochSeconds()) {
      throw new InvalidGrantError("Invalid or expired refresh token.");
    }

    // Rotate refresh token
    this.db.prepare("UPDATE oauth_tokens SET revoked = 1 WHERE token_hash = ?").run(tokenHash);

    const effectiveScope = scopes && scopes.length > 0 ? scopes.join(" ") : row.scope;
    const effectiveResource = resource?.href ?? row.resource ?? this.defaultResourceUrl?.href ?? null;
    return this.mintTokenPair(client.client_id, effectiveScope, effectiveResource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    // Allow optional static Bearer token for dev/CLI clients
    if (this.apiBearerToken && timingSafeStringEqual(token, this.apiBearerToken)) {
      return {
        token,
        clientId: "static-bearer",
        scopes: ["library"],
        expiresAt: nowEpochSeconds() + ACCESS_TOKEN_TTL_SEC,
        resource: this.defaultResourceUrl,
      };
    }

    const tokenHash = sha256Hex(token);
    const row = this.db
      .prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND token_type = 'access'")
      .get(tokenHash) as TokenRow | undefined;

    if (!row || row.revoked === 1 || row.expires_at < nowEpochSeconds()) {
      throw new InvalidTokenError("Invalid or expired access token.");
    }

    return {
      token,
      clientId: row.client_id,
      scopes: row.scope.split(" ").filter(Boolean),
      expiresAt: row.expires_at,
      resource: row.resource ? new URL(row.resource) : this.defaultResourceUrl,
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const tokenHash = sha256Hex(request.token);
    this.db
      .prepare("UPDATE oauth_tokens SET revoked = 1 WHERE token_hash = ? AND client_id = ?")
      .run(tokenHash, client.client_id);
  }

  private mintTokenPair(
    clientId: string,
    scope: string,
    resource: string | null
  ): OAuthTokens {
    const now = nowEpochSeconds();
    const accessToken = `pl_at_${crypto.randomBytes(32).toString("base64url")}`;
    const refreshToken = `pl_rt_${crypto.randomBytes(32).toString("base64url")}`;

    const insert = this.db.prepare(
      `INSERT INTO oauth_tokens (token_hash, token_type, client_id, scope, resource, expires_at, revoked)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    );

    insert.run(sha256Hex(accessToken), "access", clientId, scope, resource, now + ACCESS_TOKEN_TTL_SEC);
    insert.run(sha256Hex(refreshToken), "refresh", clientId, scope, resource, now + REFRESH_TOKEN_TTL_SEC);

    return {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: refreshToken,
      scope,
    };
  }

  private pruneExpired(): void {
    const now = nowEpochSeconds();
    this.db.prepare("DELETE FROM oauth_pending_auth WHERE expires_at < ?").run(now);
    this.db.prepare("DELETE FROM oauth_auth_codes WHERE expires_at < ?").run(now);
  }

  private isRateLimited(ip: string): boolean {
    const cutoff = Date.now() - FAILURE_WINDOW_MS;
    const attempts = (this.failedLogins.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (attempts.length === 0) {
      this.failedLogins.delete(ip);
      return false;
    }
    this.failedLogins.set(ip, attempts);
    return attempts.length >= MAX_FAILED_ATTEMPTS;
  }

  private recordFailedAttempt(ip: string): void {
    const cutoff = Date.now() - FAILURE_WINDOW_MS;
    const attempts = (this.failedLogins.get(ip) ?? []).filter((ts) => ts > cutoff);
    attempts.push(Date.now());
    this.failedLogins.set(ip, attempts);
  }
}
