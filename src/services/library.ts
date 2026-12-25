import { withTransaction, type Db } from "../db/client.js";
import { buildSafeFtsQuery, syncBookFts } from "../db/fts.js";
import {
  createId,
  inferBookCategory,
  mergeUnique,
  normalizeAuthor,
  normalizeIsbn,
  normalizeStringList,
  normalizeTitle,
  parseJsonStringArray,
} from "../utils/text.js";
import type { MetadataLookupClient } from "./metadata.js";
import {
  resolveBook,
  type BookCandidate,
  type BookCategory,
  type BookRow,
  type BookStatus,
} from "./resolver.js";

export type TasteRuleScope = "all" | "fiction" | "nonfiction";

export interface BookDto {
  book_id: string;
  title: string;
  author: string;
  isbn: string | null;
  published_year: number | null;
  page_count: number | null;
  category: BookCategory | null;
  genres: string[];
  status: BookStatus;
  pass_reason: string | null;
  metadata_source: string | null;
  created_at: string;
  updated_at: string;
}

export interface ThoughtRow {
  id: string;
  book_id: string;
  rating: number | null;
  one_liner: string | null;
  liked: string;
  disliked: string;
  moods: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ThoughtDto {
  thought_id: string;
  book_id: string;
  rating: number | null;
  one_liner: string | null;
  liked: string[];
  disliked: string[];
  moods: string[];
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  id: string;
  book_id: string;
  started_at: string | null;
  finished_at: string | null;
  outcome: "reading" | "finished" | "dnf";
  dnf_page: number | null;
  dnf_reason: string | null;
  created_at: string;
}

export interface SessionDto {
  session_id: string;
  book_id: string;
  started_at: string | null;
  finished_at: string | null;
  outcome: "reading" | "finished" | "dnf";
  dnf_page: number | null;
  dnf_reason: string | null;
  created_at: string;
}

export interface TasteRuleRow {
  id: string;
  category: "like" | "dislike" | "constraint";
  scope: TasteRuleScope;
  rule: string;
  active: number;
  created_at: string;
}

export interface TasteRuleDto {
  rule_id: string;
  category: "like" | "dislike" | "constraint";
  scope: TasteRuleScope;
  rule: string;
  created_at: string;
}

export interface LogBookInput {
  book_id?: string;
  title?: string;
  author?: string;
  isbn?: string;
  published_year?: number;
  page_count?: number;
  category?: BookCategory;
  genres?: string[];
  status?: BookStatus;
  started_at?: string;
  finished_at?: string;
  dnf_page?: number;
  dnf_reason?: string;
  pass_reason?: string;
  new_session?: boolean;
  rating?: number;
  one_liner?: string;
  liked?: string[];
  disliked?: string[];
  moods?: string[];
  notes?: string;
  skip_metadata_lookup?: boolean;
}

export type LogBookResult =
  | {
      status: "ok";
      matched_existing: boolean;
      metadata_enriched: boolean;
      book: BookDto;
      session: SessionDto | null;
      thought: ThoughtDto | null;
    }
  | {
      status: "ambiguous";
      message: string;
      candidates: BookCandidate[];
    }
  | {
      status: "error";
      message: string;
    };

export interface AddThoughtInput {
  book_id?: string;
  title?: string;
  author?: string;
  rating?: number;
  one_liner?: string;
  liked?: string[];
  disliked?: string[];
  moods?: string[];
  notes?: string;
  replace_latest?: boolean;
}

export type AddThoughtResult =
  | {
      status: "ok";
      book_id: string;
      title: string;
      author: string;
      thought: ThoughtDto;
    }
  | {
      status: "ambiguous";
      message: string;
      candidates: BookCandidate[];
    }
  | {
      status: "not_found";
      message: string;
      suggestions: BookCandidate[];
    };

export interface SearchLibraryInput {
  query?: string;
  category?: BookCategory;
  status?: BookStatus;
  min_rating?: number;
  max_rating?: number;
  genre?: string;
  mood?: string;
  author?: string;
  sort?: "recent" | "rating" | "title";
  limit?: number;
}

export interface BookSummaryDto {
  book_id: string;
  title: string;
  author: string;
  category: BookCategory | null;
  status: BookStatus;
  published_year: number | null;
  page_count: number | null;
  genres: string[];
  rating: number | null;
  one_liner: string | null;
  liked: string[];
  disliked: string[];
  moods: string[];
  pass_reason: string | null;
  dnf_reason: string | null;
  updated_at: string;
}

export type GetBookResult =
  | {
      status: "ok";
      book: BookDto;
      thoughts: ThoughtDto[];
      reading_sessions: SessionDto[];
    }
  | {
      status: "ambiguous";
      message: string;
      candidates: BookCandidate[];
    }
  | {
      status: "not_found";
      message: string;
      suggestions: BookCandidate[];
    };

export interface ManageTasteRulesInput {
  action: "list" | "add" | "remove";
  category?: "like" | "dislike" | "constraint";
  scope?: TasteRuleScope;
  rule?: string;
  rule_id?: string;
}

export function toBookDto(row: BookRow): BookDto {
  return {
    book_id: row.id,
    title: row.title,
    author: row.author,
    isbn: row.isbn,
    published_year: row.published_year,
    page_count: row.page_count,
    category: row.category ?? null,
    genres: parseJsonStringArray(row.genres),
    status: row.status,
    pass_reason: row.pass_reason,
    metadata_source: row.metadata_source,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toThoughtDto(row: ThoughtRow): ThoughtDto {
  return {
    thought_id: row.id,
    book_id: row.book_id,
    rating: row.rating,
    one_liner: row.one_liner,
    liked: parseJsonStringArray(row.liked),
    disliked: parseJsonStringArray(row.disliked),
    moods: parseJsonStringArray(row.moods),
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toSessionDto(row: SessionRow): SessionDto {
  return {
    session_id: row.id,
    book_id: row.book_id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    outcome: row.outcome,
    dnf_page: row.dnf_page,
    dnf_reason: row.dnf_reason,
    created_at: row.created_at,
  };
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function hasThoughtPayload(input: {
  rating?: number;
  one_liner?: string;
  liked?: string[];
  disliked?: string[];
  moods?: string[];
  notes?: string;
}): boolean {
  return (
    input.rating !== undefined ||
    Boolean(input.one_liner?.trim()) ||
    (input.liked !== undefined && input.liked.length > 0) ||
    (input.disliked !== undefined && input.disliked.length > 0) ||
    (input.moods !== undefined && input.moods.length > 0) ||
    Boolean(input.notes?.trim())
  );
}

export async function logBook(
  db: Db,
  metadataClient: MetadataLookupClient,
  input: LogBookInput
): Promise<LogBookResult> {
  const resolution = resolveBook(db, {
    book_id: input.book_id,
    isbn: input.isbn,
    title: input.title,
    author: input.author,
  });

  if (resolution.kind === "ambiguous") {
    return {
      status: "ambiguous",
      message: "Multiple matching books found. Retry with the exact book_id.",
      candidates: resolution.candidates,
    };
  }

  let matchedExisting = resolution.kind === "matched";
  let metadataEnriched = false;
  let enriched: {
    author?: string;
    published_year?: number | null;
    page_count?: number | null;
    isbn?: string | null;
    genres?: string[];
    source?: "open_library" | "google_books";
  } = {};

  if (!matchedExisting) {
    if (!input.title || !input.title.trim()) {
      return {
        status: "error",
        message: "A book title is required when adding a new book.",
      };
    }

    const needsMetadata =
      !input.skip_metadata_lookup &&
      (!input.author ||
        input.published_year === undefined ||
        input.page_count === undefined ||
        !input.genres?.length);

    if (needsMetadata) {
      const candidates = await metadataClient.lookup({
        title: input.title,
        author: input.author,
        isbn: input.isbn,
        limit: 1,
      });
      if (candidates.length > 0) {
        const best = candidates[0];
        enriched = {
          author: best.author || undefined,
          published_year: best.published_year,
          page_count: best.page_count,
          isbn: best.isbn,
          genres: best.genres,
          source: best.source,
        };
        metadataEnriched = true;
      }
    }
  }

  return withTransaction(db, () => {
    let bookId: string;
    let effectiveStatus: BookStatus;

    if (resolution.kind === "matched") {
      const existing = resolution.book;
      bookId = existing.id;
      effectiveStatus = input.status ?? existing.status;

      const nextTitle = input.title?.trim() || existing.title;
      const nextAuthor = input.author?.trim() || existing.author;
      const nextIsbn = normalizeIsbn(input.isbn) ?? existing.isbn;
      const nextYear = input.published_year ?? existing.published_year;
      const nextPages = input.page_count ?? existing.page_count;
      const nextGenres = input.genres
        ? mergeUnique(parseJsonStringArray(existing.genres), input.genres)
        : parseJsonStringArray(existing.genres);
      const nextCategory =
        input.category ?? existing.category ?? inferBookCategory(nextGenres);
      const nextPassReason =
        input.pass_reason !== undefined
          ? input.pass_reason.trim() || null
          : existing.pass_reason;

      db.prepare(
        `UPDATE books
         SET title = ?, author = ?, norm_title = ?, norm_author = ?,
             isbn = ?, published_year = ?, page_count = ?, category = ?, genres = ?,
             status = ?, pass_reason = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        nextTitle,
        nextAuthor,
        normalizeTitle(nextTitle),
        normalizeAuthor(nextAuthor),
        nextIsbn,
        nextYear,
        nextPages,
        nextCategory,
        JSON.stringify(nextGenres),
        effectiveStatus,
        nextPassReason,
        bookId
      );
    } else {
      const title = input.title!.trim();
      const author = input.author?.trim() || enriched.author || "";
      const normIsbnInput = normalizeIsbn(input.isbn);
      let finalIsbn = normIsbnInput ?? enriched.isbn ?? null;
      if (finalIsbn) {
        const existingIsbn = db
          .prepare("SELECT id FROM books WHERE isbn = ?")
          .get(finalIsbn) as { id: string } | undefined;
        if (existingIsbn) {
          finalIsbn = null;
        }
      }

      effectiveStatus = input.status ?? (input.rating !== undefined ? "finished" : "want_to_read");
      const genres = normalizeStringList(
        input.genres && input.genres.length > 0 ? input.genres : enriched.genres ?? []
      );
      const category = input.category ?? inferBookCategory(genres);

      bookId = createId("bk");
      db.prepare(
        `INSERT INTO books (
          id, title, author, norm_title, norm_author, isbn,
          published_year, page_count, category, genres, status, pass_reason, metadata_source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        bookId,
        title,
        author,
        normalizeTitle(title),
        normalizeAuthor(author),
        finalIsbn,
        input.published_year ?? enriched.published_year ?? null,
        input.page_count ?? enriched.page_count ?? null,
        category,
        JSON.stringify(genres),
        effectiveStatus,
        input.pass_reason?.trim() || null,
        metadataEnriched ? enriched.source ?? "open_library" : "user"
      );
    }

    // Manage reading session when status involves reading/finished/dnf or dates/dnf details provided
    let sessionDto: SessionDto | null = null;
    const shouldTouchSession =
      effectiveStatus === "reading" ||
      effectiveStatus === "finished" ||
      effectiveStatus === "dnf" ||
      Boolean(input.started_at) ||
      Boolean(input.finished_at) ||
      Boolean(input.dnf_reason) ||
      input.dnf_page !== undefined;

    if (shouldTouchSession && (effectiveStatus === "reading" || effectiveStatus === "finished" || effectiveStatus === "dnf")) {
      const openSession = input.new_session
        ? undefined
        : (db
            .prepare(
              `SELECT * FROM reading_sessions
               WHERE book_id = ? AND outcome = 'reading'
               ORDER BY created_at DESC LIMIT 1`
            )
            .get(bookId) as SessionRow | undefined);

      if (effectiveStatus === "reading") {
        if (openSession) {
          if (input.started_at) {
            db.prepare("UPDATE reading_sessions SET started_at = ? WHERE id = ?").run(
              input.started_at,
              openSession.id
            );
          }
          const updated = db
            .prepare("SELECT * FROM reading_sessions WHERE id = ?")
            .get(openSession.id) as unknown as SessionRow;
          sessionDto = toSessionDto(updated);
        } else {
          const sessionId = createId("rs");
          db.prepare(
            `INSERT INTO reading_sessions (id, book_id, started_at, outcome)
             VALUES (?, ?, ?, 'reading')`
          ).run(sessionId, bookId, input.started_at ?? todayIsoDate());
          const created = db
            .prepare("SELECT * FROM reading_sessions WHERE id = ?")
            .get(sessionId) as unknown as SessionRow;
          sessionDto = toSessionDto(created);
        }
      } else {
        // finished or dnf
        const finishDate = input.finished_at ?? todayIsoDate();
        if (openSession) {
          db.prepare(
            `UPDATE reading_sessions
             SET started_at = COALESCE(?, started_at),
                 finished_at = ?,
                 outcome = ?,
                 dnf_page = COALESCE(?, dnf_page),
                 dnf_reason = COALESCE(?, dnf_reason)
             WHERE id = ?`
          ).run(
            input.started_at ?? null,
            finishDate,
            effectiveStatus,
            input.dnf_page ?? null,
            input.dnf_reason?.trim() || null,
            openSession.id
          );
          const updated = db
            .prepare("SELECT * FROM reading_sessions WHERE id = ?")
            .get(openSession.id) as unknown as SessionRow;
          sessionDto = toSessionDto(updated);
        } else {
          // Check if we already logged a matching session on an existing book update without new_session
          const latestSession = input.new_session
            ? undefined
            : (db
                .prepare(
                  `SELECT * FROM reading_sessions
                   WHERE book_id = ? AND outcome = ?
                   ORDER BY created_at DESC LIMIT 1`
                )
                .get(bookId, effectiveStatus) as SessionRow | undefined);

          if (latestSession && matchedExisting && !input.started_at && !input.finished_at && !input.new_session) {
            if (input.dnf_page !== undefined || input.dnf_reason !== undefined) {
              db.prepare(
                `UPDATE reading_sessions
                 SET dnf_page = COALESCE(?, dnf_page),
                     dnf_reason = COALESCE(?, dnf_reason)
                 WHERE id = ?`
              ).run(input.dnf_page ?? null, input.dnf_reason?.trim() || null, latestSession.id);
            }
            const refreshed = db
              .prepare("SELECT * FROM reading_sessions WHERE id = ?")
              .get(latestSession.id) as unknown as SessionRow;
            sessionDto = toSessionDto(refreshed);
          } else {
            const sessionId = createId("rs");
            db.prepare(
              `INSERT INTO reading_sessions (
                id, book_id, started_at, finished_at, outcome, dnf_page, dnf_reason
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).run(
              sessionId,
              bookId,
              input.started_at ?? null,
              finishDate,
              effectiveStatus,
              input.dnf_page ?? null,
              input.dnf_reason?.trim() || null
            );
            const created = db
              .prepare("SELECT * FROM reading_sessions WHERE id = ?")
              .get(sessionId) as unknown as SessionRow;
            sessionDto = toSessionDto(created);
          }
        }
      }
    }

    // Optional inline thought
    let thoughtDto: ThoughtDto | null = null;
    if (hasThoughtPayload(input)) {
      const thoughtId = createId("th");
      db.prepare(
        `INSERT INTO thoughts (
          id, book_id, rating, one_liner, liked, disliked, moods, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        thoughtId,
        bookId,
        input.rating ?? null,
        input.one_liner?.trim().slice(0, 240) || null,
        JSON.stringify(normalizeStringList(input.liked)),
        JSON.stringify(normalizeStringList(input.disliked)),
        JSON.stringify(normalizeStringList(input.moods)),
        input.notes?.trim() || null
      );
      const createdThought = db
        .prepare("SELECT * FROM thoughts WHERE id = ?")
        .get(thoughtId) as unknown as ThoughtRow;
      thoughtDto = toThoughtDto(createdThought);
    }

    syncBookFts(db, bookId);

    const finalBook = db.prepare("SELECT * FROM books WHERE id = ?").get(bookId) as unknown as BookRow;
    return {
      status: "ok",
      matched_existing: matchedExisting,
      metadata_enriched: metadataEnriched,
      book: toBookDto(finalBook),
      session: sessionDto,
      thought: thoughtDto,
    };
  });
}

export function addThought(db: Db, input: AddThoughtInput): AddThoughtResult {
  const resolution = resolveBook(db, {
    book_id: input.book_id,
    title: input.title,
    author: input.author,
  });

  if (resolution.kind === "ambiguous") {
    return {
      status: "ambiguous",
      message: "Multiple matching books found. Retry with the exact book_id.",
      candidates: resolution.candidates,
    };
  }

  if (resolution.kind === "not_found") {
    return {
      status: "not_found",
      message: "Book not found in your library. Use log_book to add it first.",
      suggestions: resolution.suggestions,
    };
  }

  const book = resolution.book;

  return withTransaction(db, () => {
    let thoughtRow: ThoughtRow;

    if (input.replace_latest) {
      const latest = db
        .prepare("SELECT * FROM thoughts WHERE book_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(book.id) as ThoughtRow | undefined;

      if (latest) {
        const nextRating = input.rating !== undefined ? input.rating : latest.rating;
        const nextOneLiner =
          input.one_liner !== undefined
            ? input.one_liner.trim().slice(0, 240) || null
            : latest.one_liner;
        const nextLiked =
          input.liked !== undefined
            ? normalizeStringList(input.liked)
            : parseJsonStringArray(latest.liked);
        const nextDisliked =
          input.disliked !== undefined
            ? normalizeStringList(input.disliked)
            : parseJsonStringArray(latest.disliked);
        const nextMoods =
          input.moods !== undefined
            ? normalizeStringList(input.moods)
            : parseJsonStringArray(latest.moods);
        const nextNotes =
          input.notes !== undefined ? input.notes.trim() || null : latest.notes;

        db.prepare(
          `UPDATE thoughts
           SET rating = ?, one_liner = ?, liked = ?, disliked = ?, moods = ?, notes = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          nextRating,
          nextOneLiner,
          JSON.stringify(nextLiked),
          JSON.stringify(nextDisliked),
          JSON.stringify(nextMoods),
          nextNotes,
          latest.id
        );

        thoughtRow = db
          .prepare("SELECT * FROM thoughts WHERE id = ?")
          .get(latest.id) as unknown as ThoughtRow;
      } else {
        thoughtRow = insertThought(db, book.id, input);
      }
    } else {
      thoughtRow = insertThought(db, book.id, input);
    }

    db.prepare("UPDATE books SET updated_at = datetime('now') WHERE id = ?").run(book.id);
    syncBookFts(db, book.id);

    return {
      status: "ok",
      book_id: book.id,
      title: book.title,
      author: book.author,
      thought: toThoughtDto(thoughtRow),
    };
  });
}

function insertThought(db: Db, bookId: string, input: AddThoughtInput): ThoughtRow {
  const thoughtId = createId("th");
  db.prepare(
    `INSERT INTO thoughts (
      id, book_id, rating, one_liner, liked, disliked, moods, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    thoughtId,
    bookId,
    input.rating ?? null,
    input.one_liner?.trim().slice(0, 240) || null,
    JSON.stringify(normalizeStringList(input.liked)),
    JSON.stringify(normalizeStringList(input.disliked)),
    JSON.stringify(normalizeStringList(input.moods)),
    input.notes?.trim() || null
  );
  return db.prepare("SELECT * FROM thoughts WHERE id = ?").get(thoughtId) as unknown as ThoughtRow;
}

export function getBook(
  db: Db,
  input: { book_id?: string; title?: string; author?: string; isbn?: string }
): GetBookResult {
  const resolution = resolveBook(db, input);
  if (resolution.kind === "ambiguous") {
    return {
      status: "ambiguous",
      message: "Multiple matching books found. Retry with the exact book_id.",
      candidates: resolution.candidates,
    };
  }
  if (resolution.kind === "not_found") {
    return {
      status: "not_found",
      message: "Book not found in your library.",
      suggestions: resolution.suggestions,
    };
  }

  const book = resolution.book;
  const thoughts = (
    db
      .prepare("SELECT * FROM thoughts WHERE book_id = ? ORDER BY created_at DESC, id DESC")
      .all(book.id) as unknown as ThoughtRow[]
  ).map(toThoughtDto);

  const sessions = (
    db
      .prepare(
        "SELECT * FROM reading_sessions WHERE book_id = ? ORDER BY COALESCE(finished_at, started_at, created_at) DESC, id DESC"
      )
      .all(book.id) as unknown as SessionRow[]
  ).map(toSessionDto);

  return {
    status: "ok",
    book: toBookDto(book),
    thoughts,
    reading_sessions: sessions,
  };
}

export function searchLibrary(
  db: Db,
  input: SearchLibraryInput
): { total_matches: number; books: BookSummaryDto[] } {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  let candidateBookIds: string[] | null = null;

  if (input.query?.trim()) {
    const ftsQuery = buildSafeFtsQuery(input.query);
    if (ftsQuery) {
      const ftsRows = db
        .prepare("SELECT book_id FROM library_fts WHERE library_fts MATCH ? ORDER BY bm25(library_fts) LIMIT 200")
        .all(ftsQuery) as unknown as Array<{ book_id: string }>;
      candidateBookIds = ftsRows.map((r) => r.book_id);
      if (candidateBookIds.length === 0) {
        return { total_matches: 0, books: [] };
      }
    }
  }

  const books = db.prepare("SELECT * FROM books").all() as unknown as BookRow[];
  const thoughts = db
    .prepare("SELECT * FROM thoughts ORDER BY created_at DESC, id DESC")
    .all() as unknown as ThoughtRow[];
  const sessions = db
    .prepare(
      "SELECT * FROM reading_sessions ORDER BY COALESCE(finished_at, started_at, created_at) DESC, id DESC"
    )
    .all() as unknown as SessionRow[];

  const thoughtsByBook = new Map<string, ThoughtRow[]>();
  for (const t of thoughts) {
    const list = thoughtsByBook.get(t.book_id) ?? [];
    list.push(t);
    thoughtsByBook.set(t.book_id, list);
  }

  const dnfReasonByBook = new Map<string, string>();
  for (const s of sessions) {
    if (s.dnf_reason && !dnfReasonByBook.has(s.book_id)) {
      dnfReasonByBook.set(s.book_id, s.dnf_reason);
    }
  }

  const rankIndex = new Map<string, number>();
  if (candidateBookIds) {
    candidateBookIds.forEach((id, idx) => rankIndex.set(id, idx));
  }

  const genreFilter = input.genre?.trim().toLowerCase() ?? null;
  const moodFilter = input.mood?.trim().toLowerCase() ?? null;
  const authorFilter = normalizeAuthor(input.author);

  const summaries: BookSummaryDto[] = [];

  for (const book of books) {
    if (candidateBookIds && !rankIndex.has(book.id)) continue;
    if (input.category && book.category !== input.category) continue;
    if (input.status && book.status !== input.status) continue;
    if (authorFilter && !book.norm_author.includes(authorFilter)) continue;

    const bookThoughts = thoughtsByBook.get(book.id) ?? [];
    const rating = bookThoughts.find((t) => t.rating !== null)?.rating ?? null;
    const oneLiner = bookThoughts.find((t) => Boolean(t.one_liner))?.one_liner ?? null;

    if (input.min_rating !== undefined && (rating === null || rating < input.min_rating)) {
      continue;
    }
    if (input.max_rating !== undefined && (rating === null || rating > input.max_rating)) {
      continue;
    }

    const genres = parseJsonStringArray(book.genres);
    const liked = normalizeStringList(bookThoughts.flatMap((t) => parseJsonStringArray(t.liked)));
    const disliked = normalizeStringList(bookThoughts.flatMap((t) => parseJsonStringArray(t.disliked)));
    const moods = normalizeStringList(bookThoughts.flatMap((t) => parseJsonStringArray(t.moods)));

    if (genreFilter && !genres.some((g) => g.includes(genreFilter))) continue;
    if (moodFilter && !moods.some((m) => m.includes(moodFilter))) continue;

    summaries.push({
      book_id: book.id,
      title: book.title,
      author: book.author,
      category: book.category ?? null,
      status: book.status,
      published_year: book.published_year,
      page_count: book.page_count,
      genres,
      rating,
      one_liner: oneLiner,
      liked,
      disliked,
      moods,
      pass_reason: book.pass_reason,
      dnf_reason: dnfReasonByBook.get(book.id) ?? null,
      updated_at: book.updated_at,
    });
  }

  const sort = input.sort ?? (candidateBookIds ? undefined : "recent");
  if (sort === "rating") {
    summaries.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.updated_at.localeCompare(a.updated_at));
  } else if (sort === "title") {
    summaries.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sort === "recent") {
    summaries.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  } else if (candidateBookIds) {
    summaries.sort((a, b) => (rankIndex.get(a.book_id) ?? 9999) - (rankIndex.get(b.book_id) ?? 9999));
  }

  return {
    total_matches: summaries.length,
    books: summaries.slice(0, limit),
  };
}

export function manageTasteRules(
  db: Db,
  input: ManageTasteRulesInput
): { status: "ok" | "not_found" | "error"; message?: string; rules: TasteRuleDto[] } {
  if (input.action === "add") {
    const ruleText = input.rule?.trim();
    if (!ruleText) {
      return {
        status: "error",
        message: "Provide a non-empty rule when action is 'add'.",
        rules: listActiveTasteRules(db),
      };
    }
    const category = input.category ?? "constraint";
    const scope: TasteRuleScope = input.scope ?? "all";

    const existing = db
      .prepare(
        "SELECT id FROM taste_rules WHERE active = 1 AND lower(trim(rule)) = lower(trim(?)) AND category = ? AND scope = ?"
      )
      .get(ruleText, category, scope) as { id: string } | undefined;

    if (!existing) {
      const id = createId("tr");
      db.prepare(
        "INSERT INTO taste_rules (id, category, scope, rule, active) VALUES (?, ?, ?, ?, 1)"
      ).run(id, category, scope, ruleText);
    }

    return { status: "ok", rules: listActiveTasteRules(db) };
  }

  if (input.action === "remove") {
    let changed = 0;
    if (input.rule_id) {
      const res = db
        .prepare("UPDATE taste_rules SET active = 0 WHERE id = ? AND active = 1")
        .run(input.rule_id);
      changed = Number(res.changes);
    } else if (input.rule?.trim()) {
      const res = db
        .prepare("UPDATE taste_rules SET active = 0 WHERE lower(trim(rule)) = lower(trim(?)) AND active = 1")
        .run(input.rule.trim());
      changed = Number(res.changes);
    } else {
      return {
        status: "error",
        message: "Provide rule_id or rule text when action is 'remove'.",
        rules: listActiveTasteRules(db),
      };
    }

    if (changed === 0) {
      return {
        status: "not_found",
        message: "No matching active taste rule found.",
        rules: listActiveTasteRules(db),
      };
    }
    return { status: "ok", rules: listActiveTasteRules(db) };
  }

  return { status: "ok", rules: listActiveTasteRules(db, input.scope) };
}

export function listActiveTasteRules(db: Db, scopeFilter?: TasteRuleScope): TasteRuleDto[] {
  const rows = (
    scopeFilter && scopeFilter !== "all"
      ? db
          .prepare(
            "SELECT * FROM taste_rules WHERE active = 1 AND scope IN ('all', ?) ORDER BY created_at DESC, id DESC"
          )
          .all(scopeFilter)
      : db
          .prepare("SELECT * FROM taste_rules WHERE active = 1 ORDER BY created_at DESC, id DESC")
          .all()
  ) as unknown as TasteRuleRow[];

  return rows.map((r) => ({
    rule_id: r.id,
    category: r.category,
    scope: r.scope ?? "all",
    rule: r.rule,
    created_at: r.created_at,
  }));
}
