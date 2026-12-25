function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface ConsentPageParams {
  txId: string;
  csrfToken: string;
  clientName: string;
  scopes: string[];
  errorMessage?: string;
}

export function renderConsentPage(params: ConsentPageParams): string {
  const clientName = escapeHtml(params.clientName || "MCP Client");
  const scopesText = escapeHtml(params.scopes.length ? params.scopes.join(", ") : "library");
  const errorBlock = params.errorMessage
    ? `<p class="error" role="alert">${escapeHtml(params.errorMessage)}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Personal Library MCP</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: Canvas;
      color: CanvasText;
    }
    .card {
      width: 100%;
      max-width: 420px;
      border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
      border-radius: 12px;
      padding: 24px;
      box-sizing: border-box;
    }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { font-size: 0.95rem; line-height: 1.5; margin: 0 0 16px; opacity: 0.85; }
    .meta {
      font-size: 0.875rem;
      padding: 12px;
      border-radius: 8px;
      background: color-mix(in srgb, CanvasText 6%, transparent);
      margin-bottom: 16px;
    }
    label { display: block; font-size: 0.9rem; font-weight: 600; margin-bottom: 6px; }
    input[type="password"] {
      width: 100%;
      box-sizing: border-box;
      padding: 10px 12px;
      font-size: 1rem;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
      background: Canvas;
      color: CanvasText;
      margin-bottom: 16px;
    }
    .actions { display: flex; gap: 10px; }
    button {
      flex: 1;
      padding: 10px 14px;
      font-size: 0.95rem;
      font-weight: 600;
      border-radius: 8px;
      cursor: pointer;
      border: 1px solid transparent;
    }
    button.primary { background: #2563eb; color: #ffffff; }
    button.secondary {
      background: transparent;
      color: CanvasText;
      border-color: color-mix(in srgb, CanvasText 25%, transparent);
    }
    .error {
      color: #dc2626;
      font-weight: 500;
      padding: 10px 12px;
      border-radius: 8px;
      background: color-mix(in srgb, #dc2626 10%, transparent);
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>Personal Library MCP</h1>
    <p><strong>${clientName}</strong> wants to connect to your personal library.</p>
    <div class="meta">Scopes: <code>${scopesText}</code></div>
    ${errorBlock}
    <form method="POST" action="/oauth/consent">
      <input type="hidden" name="tx_id" value="${escapeHtml(params.txId)}" />
      <input type="hidden" name="csrf_token" value="${escapeHtml(params.csrfToken)}" />
      <label for="passphrase">Owner passphrase</label>
      <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" autofocus />
      <div class="actions">
        <button type="submit" name="action" value="approve" class="primary">Approve</button>
        <button type="submit" name="action" value="deny" class="secondary">Deny</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}
