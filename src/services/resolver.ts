import type { Db } from "../db/client.js";
import {
  normalizeAuthor,
  normalizeIsbn,
  normalizeTitle,
  stringSimilarity,
} from "../utils/text.js";

export type BookStatus = "want_to_read" | "reading" | "finished" | "dnf" | "passed";
export type BookCategory = "fiction" | "nonfiction";

export interface BookRow {
  id: string;
  title: string;
  author: string;
  norm_title: string;
  norm_author: string;
  isbn: string | null;
  published_year: number | null;
  page_count: number | null;
  category: BookCategory | null;
  genres: string;
  status: BookStatus;
  pass_reason: string | null;
  metadata_source: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookCandidate {
  book_id: string;
  title: string;
  author: string;
  status: BookStatus;
  score: number;
}

export type ResolveResult =
  | { kind: "matched"; book: BookRow }
  | { kind: "ambiguous"; candidates: BookCandidate[] }
  | { kind: "not_found"; suggestions: BookCandidate[] };

export interface BookLookupInput {
  book_id?: string;
  isbn?: string;
  title?: string;
  author?: string;
}

const STRONG_MATCH_THRESHOLD = 0.85;
const SUGGESTION_THRESHOLD = 0.5;
const AMBIGUITY_MARGIN = 0.08;

export function resolveBook(db: Db, input: BookLookupInput): ResolveResult {
  if (input.book_id) {
    const row = db
      .prepare("SELECT * FROM books WHERE id = ?")
      .get(input.book_id) as BookRow | undefined;
    return row ? { kind: "matched", book: row } : { kind: "not_found", suggestions: [] };
  }

  const normIsbn = normalizeIsbn(input.isbn);
  if (normIsbn) {
    const row = db
      .prepare("SELECT * FROM books WHERE isbn = ?")
      .get(normIsbn) as BookRow | undefined;
    if (row) return { kind: "matched", book: row };
  }

  if (!input.title || !input.title.trim()) {
    return { kind: "not_found", suggestions: [] };
  }

  const normTitle = normalizeTitle(input.title);
  const normAuthor = normalizeAuthor(input.author);

  // 1. Exact normalized title match
  const exactTitleRows = db
    .prepare("SELECT * FROM books WHERE norm_title = ?")
    .all(normTitle) as unknown as BookRow[];

  if (exactTitleRows.length === 1) {
    const only = exactTitleRows[0];
    if (!normAuthor || !only.norm_author) {
      return { kind: "matched", book: only };
    }
    const authorSim = stringSimilarity(normAuthor, only.norm_author);
    if (authorSim >= 0.65 || only.norm_author.includes(normAuthor) || normAuthor.includes(only.norm_author)) {
      return { kind: "matched", book: only };
    }
    // Same title but clearly different author -> treat as not_found with suggestion so user can log distinct edition/book
    return {
      kind: "not_found",
      suggestions: [toCandidate(only, 0.72)],
    };
  }

  if (exactTitleRows.length > 1) {
    if (normAuthor) {
      const scoredByAuthor = exactTitleRows
        .map((row) => ({
          row,
          score: authorMatchScore(normAuthor, row.norm_author),
        }))
        .sort((a, b) => b.score - a.score);

      if (
        scoredByAuthor[0].score >= 0.75 &&
        (scoredByAuthor.length === 1 || scoredByAuthor[0].score - scoredByAuthor[1].score >= 0.15)
      ) {
        return { kind: "matched", book: scoredByAuthor[0].row };
      }
    }

    return {
      kind: "ambiguous",
      candidates: exactTitleRows.map((row) => toCandidate(row, 1.0)),
    };
  }

  // 2. Fuzzy match across library
  const allBooks = db.prepare("SELECT * FROM books").all() as unknown as BookRow[];
  const scored: Array<{ row: BookRow; score: number }> = [];

  for (const row of allBooks) {
    if (hasConflictingVolumeNumbers(normTitle, row.norm_title)) continue;
    const titleSim = stringSimilarity(normTitle, row.norm_title);
    if (titleSim < SUGGESTION_THRESHOLD) continue;

    let combined = titleSim;
    if (normAuthor && row.norm_author) {
      const aSim = authorMatchScore(normAuthor, row.norm_author);
      if (aSim < 0.35) {
        // Different author penalizes fuzzy match heavily
        combined = titleSim * 0.65;
      } else {
        combined = titleSim * 0.75 + aSim * 0.25;
      }
    }

    if (combined >= SUGGESTION_THRESHOLD) {
      scored.push({ row, score: Number(combined.toFixed(3)) });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { kind: "not_found", suggestions: [] };
  }

  const top = scored[0];
  const second = scored[1];

  if (top.score >= STRONG_MATCH_THRESHOLD) {
    if (second && second.score >= STRONG_MATCH_THRESHOLD - 0.05 && top.score - second.score < AMBIGUITY_MARGIN) {
      return {
        kind: "ambiguous",
        candidates: scored.slice(0, 5).map((s) => toCandidate(s.row, s.score)),
      };
    }
    return { kind: "matched", book: top.row };
  }

  return {
    kind: "not_found",
    suggestions: scored.slice(0, 5).map((s) => toCandidate(s.row, s.score)),
  };
}

function authorMatchScore(inputNorm: string, storedNorm: string): number {
  if (!inputNorm || !storedNorm) return 0.5;
  if (inputNorm === storedNorm) return 1.0;
  if (storedNorm.includes(inputNorm) || inputNorm.includes(storedNorm)) return 0.9;
  const inputLast = inputNorm.split(" ").at(-1) ?? "";
  const storedLast = storedNorm.split(" ").at(-1) ?? "";
  if (inputLast && inputLast === storedLast) return 0.85;
  return stringSimilarity(inputNorm, storedNorm);
}

function extractVolumeTokens(normTitle: string): string[] {
  const roman = new Set(["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"]);
  return normTitle
    .split(" ")
    .filter((tok) => /^\d+$/.test(tok) || roman.has(tok));
}

function hasConflictingVolumeNumbers(a: string, b: string): boolean {
  const numsA = extractVolumeTokens(a);
  const numsB = extractVolumeTokens(b);
  if (numsA.length === 0 && numsB.length === 0) return false;
  if (numsA.length !== numsB.length) return true;
  return numsA.some((val, idx) => val !== numsB[idx]);
}

function toCandidate(row: BookRow, score: number): BookCandidate {
  return {
    book_id: row.id,
    title: row.title,
    author: row.author,
    status: row.status,
    score,
  };
}
