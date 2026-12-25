# Personal Library MCP Server

Model-agnostic [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for tracking your reading library, capturing structured thoughts, and generating grounded book recommendations across any LLM or MCP client.

See [DESIGN.md](./DESIGN.md) for the full architecture and Taste Dossier specification.

## Tools

| Tool | Purpose |
| :--- | :--- |
| `log_book` | Add/update books, status (`want_to_read`, `reading`, `finished`, `dnf`, `passed`), reading sessions, and thoughts in one call with fuzzy title matching and Open Library enrichment. |
| `add_thought` | Append or update ratings, one-liners, liked/disliked tags, moods, and full notes. |
| `get_recommendation_context` | Deterministic Taste Dossier (~1.5-2k tokens): rules, anchor favorites, DNF/passed anti-anchors, recent reads, TBR shelf, and exclusion list. |
| `search_library` | SQLite FTS5 + structured filter search returning compact summaries. |
| `get_book` | Full book record including all notes and reading sessions. |
| `manage_taste_rules` | Persistent likes, dislikes, and reading constraints across models. |
| `lookup_book_metadata` | Open Library (Google Books fallback) lookup to verify real books, authors, and page counts. |

Also includes optional MCP Prompt `recommend-books` and Resource `library://taste-profile`.

## Railway Configuration

1. Attach a persistent Railway Volume mounted at `/data`.
2. Keep replicas set to `1` (configured in `railway.json`).
3. Set environment variables on Railway:
   - `SQLITE_PATH=/data/library.db`
   - `PUBLIC_BASE_URL=https://<your-custom-domain>` (falls back to `RAILWAY_PUBLIC_DOMAIN` if unset)
   - `OWNER_PASSWORD_HASH` — generate locally with:
     ```bash
     npm run hash-password
     ```
   - `API_BEARER_TOKEN` *(optional)* — static Bearer token for CLI/dev MCP clients (Cursor, Antigravity, Claude Code)
   - `GOOGLE_BOOKS_API_KEY` *(optional)* — increases quota for Google Books fallback

## Local Development

```bash
npm install
npm run test
npm run build

# Streamable HTTP (local)
API_BEARER_TOKEN=dev-secret npm run dev

# Stdio transport (local desktop clients)
SQLITE_PATH=./data/library.db npm run stdio
```
