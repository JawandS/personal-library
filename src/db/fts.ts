import type { Db } from "./client.js";
import { parseJsonStringArray } from "../utils/text.js";

interface BookFtsRow {
  id: string;
  title: string;
  author: string;
  genres: string;
  pass_reason: string | null;
}

interface ThoughtFtsRow {
  one_liner: string | null;
  notes: string | null;
  liked: string;
  disliked: string;
  moods: string;
}

interface SessionFtsRow {
  dnf_reason: string | null;
}

export function syncBookFts(db: Db, bookId: string): void {
  db.prepare("DELETE FROM library_fts WHERE book_id = ?").run(bookId);

  const book = db
    .prepare("SELECT id, title, author, genres, pass_reason FROM books WHERE id = ?")
    .get(bookId) as BookFtsRow | undefined;

  if (!book) return;

  const thoughts = db
    .prepare("SELECT one_liner, notes, liked, disliked, moods FROM thoughts WHERE book_id = ?")
    .all(bookId) as unknown as ThoughtFtsRow[];

  const sessions = db
    .prepare("SELECT dnf_reason FROM reading_sessions WHERE book_id = ? AND dnf_reason IS NOT NULL")
    .all(bookId) as unknown as SessionFtsRow[];

  const genres = parseJsonStringArray(book.genres).join(" ");
  const oneLiners = thoughts
    .map((t) => t.one_liner)
    .filter((v): v is string => Boolean(v))
    .join(" ");

  const notesParts = [
    ...thoughts.map((t) => t.notes).filter((v): v is string => Boolean(v)),
    ...sessions.map((s) => s.dnf_reason).filter((v): v is string => Boolean(v)),
    ...(book.pass_reason ? [book.pass_reason] : []),
  ];

  const tagParts: string[] = [];
  for (const t of thoughts) {
    tagParts.push(
      ...parseJsonStringArray(t.liked),
      ...parseJsonStringArray(t.disliked),
      ...parseJsonStringArray(t.moods)
    );
  }

  db.prepare(
    `INSERT INTO library_fts (book_id, title, author, genres, one_liners, notes, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    book.id,
    book.title,
    book.author,
    genres,
    oneLiners,
    notesParts.join(" "),
    tagParts.join(" ")
  );
}

export function buildSafeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);

  if (tokens.length === 0) return null;
  return tokens.map((tok) => `"${tok}"*`).join(" OR ");
}
