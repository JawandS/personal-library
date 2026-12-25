# Personal Library MCP Server — Architecture & Design

A remote, model-agnostic [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for tracking books you've read, capturing structured thoughts, and powering grounded book recommendations across **any** LLM or MCP client (Claude, ChatGPT, Gemini, Cursor, Antigravity, local models).

---

## 1. Core Design Principles

1. **Server owns memory; host model owns reasoning.** No LLM calls happen inside the server. Instead, the server deterministically assembles a compact, high-signal **Taste Dossier** (~1.5–2k tokens) so any model—small or frontier—can reason well in one turn.
2. **Small, forgiving tool surface (7 tools).** Weak and strong models alike degrade when juggling 20+ CRUD tools or opaque UUIDs. Tools are intent-based, accept fuzzy `title` + `author` (or `book_id`), and have flat Zod schemas with MCP tool annotations (`readOnlyHint`, `idempotentHint`).
3. **Tools first; Resources & Prompts optional.** MCP client support for Resources and Prompts varies widely. Every capability works purely through Tools; a single Prompt and Resource are exposed as optional convenience.
4. **Anti-signal is as valuable as praise.** Tracking `dnf` (did not finish) reasons and `passed` (declined recommendation) books prevents every model from repeatedly recommending the same mismatched titles.
5. **Single-file portability on Railway.** Both library data and OAuth 2.1 state live in one SQLite database (WAL + FTS5) on a mounted Railway Volume so redeploys never wipe data or log out connected clients.

---

## 2. System Architecture

```mermaid
flowchart TD
    Clients["MCP Clients (Claude.ai, ChatGPT, Antigravity, Cursor, Local)"] --> HTTPS["Railway HTTPS (Single Replica)"]
    HTTPS --> Auth["Auth Layer (OAuth 2.1 + PKCE + DCR / Static Bearer)"]
    Auth --> Transport["MCP Streamable HTTP (/mcp)"]
    Transport --> Tools["7 Intent-Based Tools + 1 Prompt + 1 Resource"]
    Tools --> Core["Core Services (Resolver, Taste Dossier Builder, Metadata Enricher)"]
    Core --> SQLite["SQLite + FTS5 (/data/library.db on Railway Volume)"]
    Core -. "Optional 3s timeout" .-> OpenLib["Open Library / Google Books API"]
```

### Runtime & Stack
- **Runtime:** Node.js 24+ (TypeScript, strict mode)
- **MCP SDK:** `@modelcontextprotocol/sdk` (Streamable HTTP transport + `mcpAuthRouter`; plus a thin `stdio` entrypoint for local testing)
- **HTTP Server:** Express (native fit for `@modelcontextprotocol/sdk` OAuth & Streamable HTTP handlers)
- **Validation:** `zod` (single source of truth for runtime validation and JSON Schema emitted to models)
- **Database:** Built-in `node:sqlite` (`DatabaseSync`) with versioned SQL migrations, WAL mode, and FTS5 (zero native C++ build dependencies)

---

## 3. Data Model (SQLite + FTS5)

Database pragmas applied on startup:
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

### Domain Tables

```sql
CREATE TABLE books (
  id              TEXT PRIMARY KEY,              -- short readable ULID/nanoid (e.g. bk_01J...)
  title           TEXT NOT NULL,
  author          TEXT NOT NULL DEFAULT '',
  norm_title      TEXT NOT NULL,                 -- lowercased, stripped punctuation/leading articles
  norm_author     TEXT NOT NULL DEFAULT '',
  isbn            TEXT,
  published_year  INTEGER,
  page_count      INTEGER,
  genres          TEXT NOT NULL DEFAULT '[]',    -- JSON array of normalized lowercase strings
  status          TEXT NOT NULL CHECK (status IN (
                    'want_to_read', 'reading', 'finished', 'dnf', 'passed'
                  )),
  pass_reason     TEXT,                          -- why user declined a recommendation (for 'passed')
  metadata_source TEXT,                          -- 'user' | 'open_library' | 'google_books'
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_books_status ON books(status);
CREATE INDEX idx_books_norm ON books(norm_title, norm_author);
CREATE UNIQUE INDEX idx_books_isbn ON books(isbn) WHERE isbn IS NOT NULL;

CREATE TABLE thoughts (
  id              TEXT PRIMARY KEY,
  book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  rating          REAL CHECK (rating >= 0.5 AND rating <= 5.0), -- supports half-stars
  one_liner       TEXT,                          -- <= 240 chars; cheap high-signal summary for prompts
  liked           TEXT NOT NULL DEFAULT '[]',    -- JSON array, e.g. ["prose", "worldbuilding"]
  disliked        TEXT NOT NULL DEFAULT '[]',    -- JSON array, e.g. ["rushed ending"]
  moods           TEXT NOT NULL DEFAULT '[]',    -- JSON array, e.g. ["bleak", "atmospheric"]
  notes           TEXT,                          -- unbounded journal notes / quotes (loaded on demand)
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_thoughts_book ON thoughts(book_id, created_at DESC);

CREATE TABLE reading_sessions (
  id              TEXT PRIMARY KEY,
  book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  started_at      TEXT,                          -- ISO date YYYY-MM-DD
  finished_at     TEXT,                          -- ISO date YYYY-MM-DD
  outcome         TEXT NOT NULL CHECK (outcome IN ('reading', 'finished', 'dnf')),
  dnf_page        INTEGER,                       -- optional page/progress where user stopped
  dnf_reason      TEXT,                          -- high-value anti-recommendation signal
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sessions_book ON reading_sessions(book_id, finished_at DESC);
CREATE INDEX idx_sessions_recent ON reading_sessions(COALESCE(finished_at, started_at, created_at) DESC);

CREATE TABLE taste_rules (
  id              TEXT PRIMARY KEY,
  category        TEXT NOT NULL CHECK (category IN ('like', 'dislike', 'constraint')),
  rule            TEXT NOT NULL,                 -- e.g. "Prefer novels under 350 pages right now"
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

### Full-Text Search (FTS5)

```sql
CREATE VIRTUAL TABLE library_fts USING fts5(
  book_id UNINDEXED,
  title,
  author,
  genres,
  one_liners,
  notes,
  tags,
  tokenize = 'porter unicode61'
);
```
Maintained transactionally inside the service layer whenever a book or thought is created, updated, or deleted (cleaner than multi-table SQLite triggers for aggregating 1-to-many `thoughts`).

### OAuth 2.1 Persistence Tables (Same SQLite DB)

```sql
CREATE TABLE oauth_clients (
  client_id       TEXT PRIMARY KEY,
  client_secret   TEXT,
  redirect_uris   TEXT NOT NULL,                 -- JSON array
  client_name     TEXT,
  metadata_json   TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE oauth_auth_codes (
  code            TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  scope           TEXT NOT NULL DEFAULT 'library',
  expires_at      INTEGER NOT NULL               -- Unix epoch seconds
);

CREATE TABLE oauth_tokens (
  token_hash      TEXT PRIMARY KEY,              -- SHA-256 hash of opaque token
  token_type      TEXT NOT NULL CHECK (token_type IN ('access', 'refresh')),
  client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  scope           TEXT NOT NULL DEFAULT 'library',
  expires_at      INTEGER NOT NULL,
  revoked         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

## 4. Fuzzy Book Resolution & Duplicate Prevention

Models frequently omit IDs or slightly misspell titles (e.g., `"The Three Body Problem"` vs `"The Three-Body Problem"`). Every book-targeting tool accepts `book_id` **or** `title` (+ optional `author`):

1. **Direct ID:** If `book_id` is provided, fetch exact row (fail cleanly if missing).
2. **ISBN match:** If `isbn` is provided, match exact normalized ISBN.
3. **Normalized exact match:** Lowercase, strip punctuation, strip leading `the` / `a` / `an`, match on `norm_title` (and `norm_author` if provided).
4. **Fuzzy fallback:** Run FTS5 + Levenshtein/token-overlap check across `books`:
   - **1 strong match (score >= 0.85):** Resolve automatically and include `matched_existing: true` in the response.
   - **Multiple plausible matches (e.g., same title by two authors):** Do **not** guess or duplicate. Return `{ status: "ambiguous", candidates: [{ book_id, title, author, status }] }` with a clear instruction to retry with `book_id`.
   - **No match:** On `log_book`, create a new book (enriching metadata if enabled). On `add_thought` / `get_book`, return `not_found` with nearest suggestions if any exist.

---

## 5. MCP Tool Surface (7 Tools)

Every tool uses **flat, shallow schemas** (no deeply nested unions that break smaller models), descriptive parameter docs, and explicit MCP `annotations`.

| Tool | Annotations | Purpose & Key Inputs | Returns |
| :--- | :--- | :--- | :--- |
| **`log_book`** | `readOnly: false`, `idempotent: true` | Upsert a book, change `status`, optionally open/close a `reading_session` (`started_at`, `finished_at`, `dnf_page`, `dnf_reason`, `pass_reason`), and optionally attach an initial thought (`rating`, `one_liner`, `liked`, `disliked`, `moods`, `notes`)—all in **one call**. Auto-enriches missing metadata (`author`, `published_year`, `page_count`, `genres`, `isbn`) on new inserts unless `skip_metadata_lookup: true`. | `{ book, session, thought, metadata_enriched, matched_existing }` or `{ status: "ambiguous", candidates }` |
| **`add_thought`** | `readOnly: false`, `idempotent: false` | Append or update thoughts on an existing book (`book_id` or `title` + optional `author`): `rating`, `one_liner`, `liked`, `disliked`, `moods`, `notes`. Supports updating the latest thought (`replace_latest: true`) or adding a new journal entry. | `{ book_id, title, thought }` |
| **`get_recommendation_context`** | `readOnly: true`, `idempotent: true` | Primary recommendation endpoint. Optional filters: `mood`, `genre`, `max_pages`, `seed_book`, `prefer_tbr_only`, `exclude_authors`. Assembles the token-budgeted **Taste Dossier** (Section 6). | Structured Taste Dossier + compact `already_tracked` exclusion list + brief `guidance` |
| **`search_library`** | `readOnly: true`, `idempotent: true` | Search and filter books via FTS5 `query` + optional `status`, `min_rating`, `max_rating`, `genre`, `mood`, `author`, `sort` (`recent` \| `rating` \| `title`), `limit` (default 20, max 50). | Compact book summaries (`book_id`, `title`, `author`, `status`, `rating`, `one_liner`, `genres`, `moods`)—excludes long `notes` to protect context. |
| **`get_book`** | `readOnly: true`, `idempotent: true` | Fetch full details for one book (`book_id` or fuzzy `title` + optional `author`). | Full `book` record + all `thoughts` (including full `notes`) + all `reading_sessions`. |
| **`manage_taste_rules`** | `readOnly: false`, `idempotent: true` | `action: "list" \| "add" \| "remove"`. Adds or deactivates persistent user rules (`category: "like" \| "dislike" \| "constraint"`, `rule`, or `rule_id` for removal). | Active `taste_rules` list. |
| **`lookup_book_metadata`** | `readOnly: true`, `openWorld: true` | Query Open Library (fallback: Google Books) by `query` (title/author) or `isbn`. Lets models verify real authors, years, and page counts before recommending or logging. | Up to 5 normalized candidates (`title`, `author`, `published_year`, `page_count`, `isbn`, `genres`, `description_snippet`). |

### Optional MCP Primitives (Best-Effort Sugar)
- **Prompt `recommend-books`:** Optional arguments (`mood`, `constraints`). Instructs the host to call `get_recommendation_context`, reason over anchors/rules, optionally verify unfamiliar picks with `lookup_book_metadata`, and offer to save reactions via `log_book`.
- **Resource `library://taste-profile`:** Read-only JSON snapshot of the default Taste Dossier (for clients that support attaching resources directly).

---

## 6. Taste Dossier Algorithm (`get_recommendation_context`)

Designed to stay within **~1,200–2,000 tokens** whether the library has 5 books or 1,000 books, with zero server-side LLM calls:

1. **Library Stats (compact):** Total counts by status (`finished`, `reading`, `want_to_read`, `dnf`, `passed`) + top recurring `liked` / `disliked` / `genres` tags with frequencies.
2. **Active `taste_rules`:** All active rules verbatim (typically 3–15 short lines).
3. **Seed Book Focus (if `seed_book` passed):** Full summary + `liked`/`disliked`/`moods`/`one_liner` of that book (plus latest note snippet <= 400 chars).
4. **Anchor Favorites (up to 10 books):**
   - Pull `finished` books with `rating >= 4.0` (or latest positive thoughts).
   - If `mood` or `genre` is provided, score matching books first (e.g., +3 for matching mood/genre/FTS hit, +1 per star above 3.5), then backfill with highest-rated all-time favorites so the model sees both local and global taste.
   - Include only: `title`, `author`, `rating`, `one_liner`, `liked`, `moods`, `page_count`.
5. **Anti-Anchors (up to 8 books):**
   - Pull `dnf` books (with `dnf_reason`), low-rated `finished` books (`rating <= 2.5` with `disliked` + `one_liner`), and recent `passed` recs (with `pass_reason`).
6. **Recent Trajectory (last 6 books):**
   - Most recently finished or currently reading books (`title`, `author`, `status`, `rating`, `one_liner`, `finished_at`) so the model understands current momentum and avoids genre fatigue unless requested.
7. **TBR Shelf Candidates (`want_to_read`, up to 12 books):**
   - Filtered by `genre`/`max_pages` if provided, so the model can surface forgotten shelf picks alongside net-new recommendations.
8. **Compact Exclusion List (`already_tracked`):**
   - Every `finished`, `reading`, `dnf`, and `passed` book formatted minimally as `"Title — Author"` (100 books ≈ 600 tokens; if library exceeds 400 books, prioritize same-genre/same-author/recent entries and set `exclusion_list_truncated: true` with a reminder to check via `search_library`).
9. **Model-Agnostic Guidance Field:**
   - Short 3-line instruction embedded in the JSON payload:
     - Never recommend books in `already_tracked`.
     - Tie each recommendation explicitly to specific anchor favorites, anti-anchors, or `taste_rules`.
     - If the user says they want to read or skip a pick, offer to record it via `log_book` (`want_to_read` or `passed` with `pass_reason`).

### Cold-Start Behavior (< 3 rated books)
When the library is nearly empty, `get_recommendation_context` returns `cold_start: true` and instructs the model to ask 2–3 quick taste calibration questions (favorite books/films, current mood, dealbreakers) and save answers via `manage_taste_rules` or `log_book`.

---

## 7. Authentication (OAuth 2.1 + Bearer Fallback)

Remote MCP clients (Claude.ai, ChatGPT) discover auth via standard RFC metadata and register dynamically.

### Endpoints
- `GET /.well-known/oauth-protected-resource` — points to `PUBLIC_BASE_URL` authorization server
- `GET /.well-known/oauth-authorization-server` — advertises `/authorize`, `/token`, `/register`, `S256` PKCE
- `POST /register` — Dynamic Client Registration, stored in `oauth_clients`
- `GET /authorize` & `POST /authorize` — renders minimal, dark/light-friendly HTML consent page requesting the **owner passphrase** (verified via `crypto.scryptSync` timing-safe compare against `OWNER_PASSWORD_HASH`) + CSRF token + IP rate limiting (5 attempts / 15 min)
- `POST /token` — exchanges PKCE auth code or refresh token for opaque access token (1h TTL) + refresh token (30d rolling TTL), stored SHA-256 hashed in `oauth_tokens`

### Dev/CLI Bearer Fallback
- If `API_BEARER_TOKEN` is set in Railway env vars, middleware also accepts `Authorization: Bearer <API_BEARER_TOKEN>` (timing-safe compare) before checking `oauth_tokens`.
- All `/mcp` requests without a valid token return `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_BASE_URL>/.well-known/oauth-protected-resource"`.

---

## 8. External Metadata Enrichment

- **Primary:** Open Library Search API (`https://openlibrary.org/search.json`) — free, no API key required.
- **Fallback:** Google Books Volumes API (`https://www.googleapis.com/books/v1/volumes`) — optional `GOOGLE_BOOKS_API_KEY` if higher quota is desired.
- **Guardrails:**
  - Hard **3-second `AbortSignal.timeout(3000)`** per request.
  - Strictly **non-blocking**: if lookup fails or times out during `log_book`, save the book with user-provided fields and return `metadata_enriched: false`.
  - Never overwrite explicit user-supplied fields (`author`, `genres`, `page_count`, `published_year`).

---

## 9. Railway Deployment Blueprint

| Setting | Value |
| :--- | :--- |
| **Service type** | Single web service (Node.js / Dockerfile) |
| **Replicas** | `1` (required for SQLite volume lock) |
| **Volume mount** | Mount path `/data` |
| **Health check** | `GET /health` → verifies SQLite `SELECT 1` and returns `{ ok: true, books_count }` |
| **Env vars** | `PUBLIC_BASE_URL`, `SQLITE_PATH=/data/library.db`, `OWNER_PASSWORD_HASH`, `API_BEARER_TOKEN` (optional), `PORT` (Railway-injected) |

---

## 10. Project Structure & Verification Plan

```text
personal-library/
├── DESIGN.md
├── package.json
├── tsconfig.json
├── Dockerfile
├── src/
│   ├── index.ts                 # Express HTTP server (/mcp, OAuth routes, /health)
│   ├── stdio.ts                 # Local stdio entrypoint for fast dev/testing
│   ├── config.ts                # Validated env config
│   ├── db/
│   │   ├── client.ts            # SQLite connection + pragmas + migration runner
│   │   ├── migrations/          # 001_initial.sql
│   │   └── fts.ts               # FTS5 sync helpers
│   ├── services/
│   │   ├── resolver.ts          # Fuzzy book matching & deduplication
│   │   ├── library.ts           # Book, thought, session, taste_rule operations
│   │   ├── dossier.ts           # Deterministic Taste Dossier builder
│   │   └── metadata.ts          # Open Library + Google Books client
│   ├── auth/
│   │   ├── provider.ts          # OAuthServerProvider backed by SQLite
│   │   ├── middleware.ts        # OAuth + optional static Bearer verification
│   │   └── consentPage.ts       # Single-owner passphrase HTML form
│   └── mcp/
│       ├── server.ts            # Registers 7 tools, 1 prompt, 1 resource
│       └── schemas.ts           # Flat Zod input/output schemas
└── tests/
    ├── resolver.test.ts         # Fuzzy match, ambiguity, dedupe
    ├── dossier.test.ts          # Cold start, mood boosting, exclusion cap, token budget
    ├── auth.test.ts             # PKCE OAuth 2.1 flow + Bearer fallback + restart persistence
    └── mcp-e2e.test.ts          # Full Streamable HTTP tool round-trips
```

### Model-Agnostic Verification Matrix (Post-Implementation)
Before calling v1 done, test the exact same 5 conversational scenarios across at least **2–3 different models** (e.g., a fast/smaller model and a frontier model):
1. **Cold start:** "I want a sci-fi book to read" on an empty DB → model asks calibration questions & saves `taste_rules`.
2. **One-shot logging:** "Just finished *Piranesi*, loved the atmosphere, 5 stars, short and dreamy" → single `log_book` call, metadata enriched.
3. **Ambiguous title:** Two books with similar titles → model receives candidates and resolves cleanly without creating duplicates.
4. **Grounded recommendations:** Ask for recs with 20+ seeded books (including DNFs and `passed` recs) → model calls `get_recommendation_context`, avoids all tracked books, and cites specific anchors/DNFs.
5. **Reconnect persistence:** Restart server container → existing OAuth refresh/access tokens keep working without re-login.
