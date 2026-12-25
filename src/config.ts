export interface AppConfig {
  port: number;
  sqlitePath: string;
  publicBaseUrl: string | null;
  apiBearerToken: string | null;
  ownerPasswordHash: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const portRaw = env.PORT ?? "3000";
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${portRaw}`);
  }

  return {
    port,
    sqlitePath: env.SQLITE_PATH?.trim() || "./data/library.db",
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") || null,
    apiBearerToken: env.API_BEARER_TOKEN?.trim() || null,
    ownerPasswordHash: env.OWNER_PASSWORD_HASH?.trim() || null,
  };
}
