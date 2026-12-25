export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "001_initial",
    sql: `
      CREATE TABLE IF NOT EXISTS books (
        id              TEXT PRIMARY KEY,
        title           TEXT NOT NULL,
        author          TEXT NOT NULL DEFAULT '',
        norm_title      TEXT NOT NULL,
        norm_author     TEXT NOT NULL DEFAULT '',
        isbn            TEXT,
        published_year  INTEGER,
        page_count      INTEGER,
        genres          TEXT NOT NULL DEFAULT '[]',
        status          TEXT NOT NULL CHECK (status IN (
                          'want_to_read', 'reading', 'finished', 'dnf', 'passed'
                        )),
        pass_reason     TEXT,
        metadata_source TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_books_status ON books(status);
      CREATE INDEX IF NOT EXISTS idx_books_norm ON books(norm_title, norm_author);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_books_isbn ON books(isbn) WHERE isbn IS NOT NULL;

      CREATE TABLE IF NOT EXISTS thoughts (
        id              TEXT PRIMARY KEY,
        book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        rating          REAL CHECK (rating >= 0.5 AND rating <= 5.0),
        one_liner       TEXT,
        liked           TEXT NOT NULL DEFAULT '[]',
        disliked        TEXT NOT NULL DEFAULT '[]',
        moods           TEXT NOT NULL DEFAULT '[]',
        notes           TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_thoughts_book ON thoughts(book_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS reading_sessions (
        id              TEXT PRIMARY KEY,
        book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        started_at      TEXT,
        finished_at     TEXT,
        outcome         TEXT NOT NULL CHECK (outcome IN ('reading', 'finished', 'dnf')),
        dnf_page        INTEGER,
        dnf_reason      TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_book ON reading_sessions(book_id, finished_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_recent ON reading_sessions(COALESCE(finished_at, started_at, created_at) DESC);

      CREATE TABLE IF NOT EXISTS taste_rules (
        id              TEXT PRIMARY KEY,
        category        TEXT NOT NULL CHECK (category IN ('like', 'dislike', 'constraint')),
        rule            TEXT NOT NULL,
        active          INTEGER NOT NULL DEFAULT 1,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
        book_id UNINDEXED,
        title,
        author,
        genres,
        one_liners,
        notes,
        tags,
        tokenize = 'porter unicode61'
      );

      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id       TEXT PRIMARY KEY,
        client_secret   TEXT,
        redirect_uris   TEXT NOT NULL,
        client_name     TEXT,
        metadata_json   TEXT NOT NULL,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS oauth_auth_codes (
        code            TEXT PRIMARY KEY,
        client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        redirect_uri    TEXT NOT NULL,
        code_challenge  TEXT NOT NULL,
        scope           TEXT NOT NULL DEFAULT 'library',
        expires_at      INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_tokens (
        token_hash      TEXT PRIMARY KEY,
        token_type      TEXT NOT NULL CHECK (token_type IN ('access', 'refresh')),
        client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        scope           TEXT NOT NULL DEFAULT 'library',
        expires_at      INTEGER NOT NULL,
        revoked         INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    version: 2,
    name: "002_oauth_extensions",
    sql: `
      ALTER TABLE oauth_auth_codes ADD COLUMN resource TEXT;
      ALTER TABLE oauth_tokens ADD COLUMN resource TEXT;

      CREATE TABLE IF NOT EXISTS oauth_pending_auth (
        tx_id           TEXT PRIMARY KEY,
        csrf_token      TEXT NOT NULL,
        client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        redirect_uri    TEXT NOT NULL,
        code_challenge  TEXT NOT NULL,
        scope           TEXT NOT NULL DEFAULT 'library',
        state           TEXT,
        resource        TEXT,
        expires_at      INTEGER NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: "003_book_category",
    sql: `
      ALTER TABLE books ADD COLUMN category TEXT CHECK (category IN ('fiction', 'nonfiction'));
      CREATE INDEX IF NOT EXISTS idx_books_category ON books(category);
      ALTER TABLE taste_rules ADD COLUMN scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'fiction', 'nonfiction'));
    `,
  },
];
