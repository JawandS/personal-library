import type { Db } from "../db/client.js";
import { buildSafeFtsQuery } from "../db/fts.js";
import { normalizeAuthor, normalizeStringList, parseJsonStringArray } from "../utils/text.js";
import {
  listActiveTasteRules,
  type SessionRow,
  type TasteRuleDto,
  type ThoughtRow,
} from "./library.js";
import {
  resolveBook,
  type BookCategory,
  type BookRow,
  type BookStatus,
} from "./resolver.js";

export interface RecommendationContextInput {
  category?: BookCategory;
  mood?: string;
  genre?: string;
  max_pages?: number;
  seed_book?: string;
  prefer_tbr_only?: boolean;
  exclude_authors?: string[];
}

interface AnchorEntry {
  title: string;
  author: string;
  category: BookCategory | null;
  rating: number | null;
  page_count: number | null;
  genres: string[];
  one_liner: string | null;
  liked: string[];
  moods: string[];
}

interface AntiAnchorEntry {
  title: string;
  author: string;
  category: BookCategory | null;
  status: BookStatus;
  rating: number | null;
  reason: string | null;
  disliked: string[];
}

interface RecentEntry {
  title: string;
  author: string;
  category: BookCategory | null;
  status: BookStatus;
  rating: number | null;
  one_liner: string | null;
  date: string;
}

interface TbrEntry {
  book_id: string;
  title: string;
  author: string;
  category: BookCategory | null;
  page_count: number | null;
  genres: string[];
  one_liner: string | null;
}

export interface TasteDossier {
  cold_start: boolean;
  requested_filters: {
    category: BookCategory | null;
    mood: string | null;
    genre: string | null;
    max_pages: number | null;
    seed_book: string | null;
    prefer_tbr_only: boolean;
    exclude_authors: string[];
  };
  library_stats: {
    counts_by_status: Record<BookStatus, number>;
    counts_by_category: { fiction: number; nonfiction: number; uncategorized: number };
    top_genres: Array<{ tag: string; count: number }>;
    top_liked: Array<{ tag: string; count: number }>;
    top_disliked: Array<{ tag: string; count: number }>;
    top_moods: Array<{ tag: string; count: number }>;
  };
  taste_rules: TasteRuleDto[];
  seed_book_focus: {
    title: string;
    author: string;
    category: BookCategory | null;
    status: BookStatus;
    rating: number | null;
    one_liner: string | null;
    liked: string[];
    disliked: string[];
    moods: string[];
    note_snippet: string | null;
  } | null;
  anchor_favorites: AnchorEntry[];
  anchor_favorites_by_category: {
    fiction: AnchorEntry[];
    nonfiction: AnchorEntry[];
  };
  anti_anchors: AntiAnchorEntry[];
  recent_trajectory: RecentEntry[];
  tbr_candidates: TbrEntry[];
  already_tracked: string[];
  exclusion_list_truncated: boolean;
  guidance: string[];
}

const MAX_ANCHORS = 10;
const MAX_ANCHORS_PER_CATEGORY = 6;
const MAX_ANTI_ANCHORS = 8;
const MAX_RECENT = 6;
const MAX_TBR = 12;
const MAX_EXCLUSIONS = 400;

export function buildRecommendationContext(
  db: Db,
  input: RecommendationContextInput = {}
): TasteDossier {
  const allBooks = db.prepare("SELECT * FROM books").all() as unknown as BookRow[];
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
    const arr = thoughtsByBook.get(t.book_id) ?? [];
    arr.push(t);
    thoughtsByBook.set(t.book_id, arr);
  }

  const latestSessionByBook = new Map<string, SessionRow>();
  for (const s of sessions) {
    if (!latestSessionByBook.has(s.book_id)) {
      latestSessionByBook.set(s.book_id, s);
    }
  }

  const categoryFilter = input.category ?? null;
  const scopedBooks = categoryFilter
    ? allBooks.filter((b) => b.category === categoryFilter)
    : allBooks;

  // Global category counts + scoped status & tag frequencies
  const countsByCategory = { fiction: 0, nonfiction: 0, uncategorized: 0 };
  for (const b of allBooks) {
    if (b.category === "fiction") countsByCategory.fiction++;
    else if (b.category === "nonfiction") countsByCategory.nonfiction++;
    else countsByCategory.uncategorized++;
  }

  const countsByStatus: Record<BookStatus, number> = {
    want_to_read: 0,
    reading: 0,
    finished: 0,
    dnf: 0,
    passed: 0,
  };
  const genreFreq = new Map<string, number>();
  const likedFreq = new Map<string, number>();
  const dislikedFreq = new Map<string, number>();
  const moodFreq = new Map<string, number>();

  let ratedFinishedCount = 0;

  for (const book of scopedBooks) {
    countsByStatus[book.status]++;
    const bookThoughts = thoughtsByBook.get(book.id) ?? [];
    const rating = bookThoughts.find((t) => t.rating !== null)?.rating ?? null;
    if (book.status === "finished" && (rating !== null || bookThoughts.length > 0)) {
      ratedFinishedCount++;
    }

    if (book.status === "finished" && (rating === null || rating >= 3.5)) {
      for (const g of parseJsonStringArray(book.genres)) {
        genreFreq.set(g, (genreFreq.get(g) ?? 0) + 1);
      }
    }
    for (const t of bookThoughts) {
      for (const l of parseJsonStringArray(t.liked)) {
        likedFreq.set(l, (likedFreq.get(l) ?? 0) + 1);
      }
      for (const d of parseJsonStringArray(t.disliked)) {
        dislikedFreq.set(d, (dislikedFreq.get(d) ?? 0) + 1);
      }
      for (const m of parseJsonStringArray(t.moods)) {
        moodFreq.set(m, (moodFreq.get(m) ?? 0) + 1);
      }
    }
  }

  const moodTerm = input.mood?.trim().toLowerCase() ?? null;
  const genreTerm = input.genre?.trim().toLowerCase() ?? null;
  const excludeAuthorNorms = new Set(
    (input.exclude_authors ?? []).map((a) => normalizeAuthor(a)).filter(Boolean)
  );

  // Optional FTS boost set for mood/genre relevance
  const ftsBoostIds = new Set<string>();
  const combinedHint = [moodTerm, genreTerm].filter(Boolean).join(" ");
  if (combinedHint) {
    const ftsQuery = buildSafeFtsQuery(combinedHint);
    if (ftsQuery) {
      const hits = db
        .prepare("SELECT book_id FROM library_fts WHERE library_fts MATCH ? LIMIT 50")
        .all(ftsQuery) as unknown as Array<{ book_id: string }>;
      for (const h of hits) ftsBoostIds.add(h.book_id);
    }
  }

  // Seed book focus
  let seedBookFocus: TasteDossier["seed_book_focus"] = null;
  if (input.seed_book?.trim()) {
    const resolved = resolveBook(db, { title: input.seed_book.trim() });
    if (resolved.kind === "matched") {
      const b = resolved.book;
      const bt = thoughtsByBook.get(b.id) ?? [];
      const firstNote = bt.find((t) => Boolean(t.notes))?.notes ?? null;
      seedBookFocus = {
        title: b.title,
        author: b.author,
        category: b.category ?? null,
        status: b.status,
        rating: bt.find((t) => t.rating !== null)?.rating ?? null,
        one_liner: bt.find((t) => Boolean(t.one_liner))?.one_liner ?? null,
        liked: normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.liked))),
        disliked: normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.disliked))),
        moods: normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.moods))),
        note_snippet: firstNote ? firstNote.slice(0, 400) : null,
      };
    }
  }

  // Anchor favorites: finished with rating >= 4.0 (or unrated with liked tags/one_liner)
  const anchorCandidates: Array<{ score: number; entry: AnchorEntry }> = [];
  for (const b of scopedBooks) {
    if (b.status !== "finished") continue;
    const bt = thoughtsByBook.get(b.id) ?? [];
    const rating = bt.find((t) => t.rating !== null)?.rating ?? null;
    const liked = normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.liked)));
    const moods = normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.moods)));
    const genres = parseJsonStringArray(b.genres);
    const oneLiner = bt.find((t) => Boolean(t.one_liner))?.one_liner ?? null;

    if (rating !== null && rating < 4.0) continue;
    if (rating === null && liked.length === 0 && !oneLiner) continue;

    let score = rating !== null ? (rating - 3.0) * 2 : 1.5;
    if (genreTerm && genres.some((g) => g.includes(genreTerm))) score += 3.5;
    if (moodTerm && moods.some((m) => m.includes(moodTerm))) score += 3.5;
    if (ftsBoostIds.has(b.id)) score += 2.0;
    if (oneLiner) score += 0.5;
    if (liked.length > 0) score += 0.5;

    anchorCandidates.push({
      score,
      entry: {
        title: b.title,
        author: b.author,
        category: b.category ?? null,
        rating,
        page_count: b.page_count,
        genres: genres.slice(0, 4),
        one_liner: oneLiner,
        liked: liked.slice(0, 5),
        moods: moods.slice(0, 4),
      },
    });
  }
  anchorCandidates.sort((a, b) => b.score - a.score || (b.entry.rating ?? 0) - (a.entry.rating ?? 0));
  const anchorFavorites = anchorCandidates.slice(0, MAX_ANCHORS).map((c) => c.entry);
  const anchorFavoritesByCategory = {
    fiction: anchorCandidates
      .filter((c) => c.entry.category === "fiction")
      .slice(0, MAX_ANCHORS_PER_CATEGORY)
      .map((c) => c.entry),
    nonfiction: anchorCandidates
      .filter((c) => c.entry.category === "nonfiction")
      .slice(0, MAX_ANCHORS_PER_CATEGORY)
      .map((c) => c.entry),
  };

  // Anti-anchors: dnf + low-rated finished + passed (within category scope if filtered)
  const antiCandidates: Array<{ priority: number; updated: string; entry: AntiAnchorEntry }> = [];
  for (const b of scopedBooks) {
    const bt = thoughtsByBook.get(b.id) ?? [];
    const rating = bt.find((t) => t.rating !== null)?.rating ?? null;
    const disliked = normalizeStringList(bt.flatMap((t) => parseJsonStringArray(t.disliked)));
    const oneLiner = bt.find((t) => Boolean(t.one_liner))?.one_liner ?? null;
    const latestSession = latestSessionByBook.get(b.id);

    if (b.status === "dnf") {
      antiCandidates.push({
        priority: 3,
        updated: b.updated_at,
        entry: {
          title: b.title,
          author: b.author,
          category: b.category ?? null,
          status: b.status,
          rating,
          reason: latestSession?.dnf_reason ?? oneLiner,
          disliked: disliked.slice(0, 4),
        },
      });
    } else if (b.status === "finished" && rating !== null && rating <= 2.5) {
      antiCandidates.push({
        priority: 2,
        updated: b.updated_at,
        entry: {
          title: b.title,
          author: b.author,
          category: b.category ?? null,
          status: b.status,
          rating,
          reason: oneLiner,
          disliked: disliked.slice(0, 4),
        },
      });
    } else if (b.status === "passed") {
      antiCandidates.push({
        priority: 1,
        updated: b.updated_at,
        entry: {
          title: b.title,
          author: b.author,
          category: b.category ?? null,
          status: b.status,
          rating: null,
          reason: b.pass_reason ?? oneLiner,
          disliked: disliked.slice(0, 4),
        },
      });
    }
  }
  antiCandidates.sort((a, b) => b.priority - a.priority || b.updated.localeCompare(a.updated));
  const antiAnchors = antiCandidates.slice(0, MAX_ANTI_ANCHORS).map((c) => c.entry);

  // Recent trajectory: reading + finished ordered by most recent session or updated_at
  const recentCandidates: RecentEntry[] = [];
  for (const b of scopedBooks) {
    if (b.status !== "finished" && b.status !== "reading") continue;
    const bt = thoughtsByBook.get(b.id) ?? [];
    const latestSession = latestSessionByBook.get(b.id);
    const date =
      latestSession?.finished_at ??
      latestSession?.started_at ??
      b.updated_at.slice(0, 10);
    recentCandidates.push({
      title: b.title,
      author: b.author,
      category: b.category ?? null,
      status: b.status,
      rating: bt.find((t) => t.rating !== null)?.rating ?? null,
      one_liner: bt.find((t) => Boolean(t.one_liner))?.one_liner ?? null,
      date,
    });
  }
  recentCandidates.sort((a, b) => b.date.localeCompare(a.date));
  const recentTrajectory = recentCandidates.slice(0, MAX_RECENT);

  // TBR candidates
  const tbrCandidates: TbrEntry[] = [];
  for (const b of scopedBooks) {
    if (b.status !== "want_to_read") continue;
    if (input.max_pages !== undefined && b.page_count !== null && b.page_count > input.max_pages) {
      continue;
    }
    if (excludeAuthorNorms.size > 0 && isExcludedAuthor(b.norm_author, excludeAuthorNorms)) {
      continue;
    }
    const genres = parseJsonStringArray(b.genres);
    if (genreTerm && genres.length > 0 && !genres.some((g) => g.includes(genreTerm))) {
      continue;
    }
    const bt = thoughtsByBook.get(b.id) ?? [];
    tbrCandidates.push({
      book_id: b.id,
      title: b.title,
      author: b.author,
      category: b.category ?? null,
      page_count: b.page_count,
      genres: genres.slice(0, 4),
      one_liner: bt.find((t) => Boolean(t.one_liner))?.one_liner ?? null,
    });
  }

  // Exclusion list always covers ALL tracked books across categories (prioritizing requested category if truncated)
  const trackedBooks = allBooks
    .filter((b) => b.status !== "want_to_read")
    .sort((a, b) => {
      const aCat = categoryFilter && a.category === categoryFilter ? 2 : 0;
      const bCat = categoryFilter && b.category === categoryFilter ? 2 : 0;
      const aMatch =
        aCat +
        ((genreTerm && parseJsonStringArray(a.genres).some((g) => g.includes(genreTerm))) || ftsBoostIds.has(a.id)
          ? 1
          : 0);
      const bMatch =
        bCat +
        ((genreTerm && parseJsonStringArray(b.genres).some((g) => g.includes(genreTerm))) || ftsBoostIds.has(b.id)
          ? 1
          : 0);
      if (bMatch !== aMatch) return bMatch - aMatch;
      return b.updated_at.localeCompare(a.updated_at);
    });

  const exclusionListTruncated = trackedBooks.length > MAX_EXCLUSIONS;
  const alreadyTracked = trackedBooks
    .slice(0, MAX_EXCLUSIONS)
    .map((b) => (b.author ? `${b.title} - ${b.author}` : b.title));

  // Scope taste rules: include 'all' + requested category (or all rules when unfiltered)
  const tasteRules = listActiveTasteRules(db, categoryFilter ?? undefined);
  const coldStart = ratedFinishedCount < 3;

  const guidance: string[] = [];
  if (coldStart) {
    const scopeLabel = categoryFilter ? `${categoryFilter} ` : "";
    guidance.push(
      `Library has fewer than 3 rated finished ${scopeLabel}books (cold start): ask 2-3 quick calibration questions and save stated preferences with manage_taste_rules (using scope="${categoryFilter ?? "all"}") or log_book.`
    );
  }
  if (!categoryFilter) {
    guidance.push(
      "Keep fiction and non-fiction taste signals separate: use anchor_favorites_by_category and each taste_rule's scope, or re-call get_recommendation_context with category='fiction' or 'nonfiction' once the user's preference is clear."
    );
  }
  guidance.push(
    "Never recommend any book listed in already_tracked. If exclusion_list_truncated is true, verify borderline picks with search_library."
  );
  if (input.prefer_tbr_only) {
    guidance.push(
      "Prioritize recommendations strictly from tbr_candidates and explain why each pick fits anchor_favorites, anti_anchors, and taste_rules."
    );
  } else {
    guidance.push(
      "Ground each recommendation in specific anchor_favorites, anti_anchors (DNFs/passed), and taste_rules. Optionally surface 1 relevant pick from tbr_candidates."
    );
  }
  guidance.push(
    "When uncertain about page counts or publication details, verify via lookup_book_metadata. If the user reacts to a pick, offer to save it with log_book (including category: 'fiction' or 'nonfiction')."
  );

  return {
    cold_start: coldStart,
    requested_filters: {
      category: categoryFilter,
      mood: moodTerm,
      genre: genreTerm,
      max_pages: input.max_pages ?? null,
      seed_book: input.seed_book?.trim() || null,
      prefer_tbr_only: Boolean(input.prefer_tbr_only),
      exclude_authors: input.exclude_authors ?? [],
    },
    library_stats: {
      counts_by_status: countsByStatus,
      counts_by_category: countsByCategory,
      top_genres: topFreq(genreFreq, 8),
      top_liked: topFreq(likedFreq, 8),
      top_disliked: topFreq(dislikedFreq, 8),
      top_moods: topFreq(moodFreq, 8),
    },
    taste_rules: tasteRules,
    seed_book_focus: seedBookFocus,
    anchor_favorites: anchorFavorites,
    anchor_favorites_by_category: anchorFavoritesByCategory,
    anti_anchors: antiAnchors,
    recent_trajectory: recentTrajectory,
    tbr_candidates: tbrCandidates.slice(0, MAX_TBR),
    already_tracked: alreadyTracked,
    exclusion_list_truncated: exclusionListTruncated,
    guidance,
  };
}

function topFreq(map: Map<string, number>, limit: number): Array<{ tag: string; count: number }> {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag, count]) => ({ tag, count }));
}

function isExcludedAuthor(normAuthor: string, excluded: Set<string>): boolean {
  if (!normAuthor) return false;
  for (const ex of excluded) {
    if (normAuthor === ex || normAuthor.includes(ex) || ex.includes(normAuthor)) {
      return true;
    }
  }
  return false;
}
