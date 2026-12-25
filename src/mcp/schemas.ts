import { z } from "zod";

export const BookStatusSchema = z.enum([
  "want_to_read",
  "reading",
  "finished",
  "dnf",
  "passed",
]);

export const BookCategorySchema = z.enum(["fiction", "nonfiction"]);
export const TasteRuleScopeSchema = z.enum(["all", "fiction", "nonfiction"]);

export const LogBookInputSchema = {
  book_id: z
    .string()
    .optional()
    .describe("Existing book ID (optional; omit to match by title/author or create new)."),
  title: z
    .string()
    .min(1)
    .optional()
    .describe("Book title (required when adding a new book; fuzzy-matched against existing books)."),
  author: z.string().optional().describe("Book author name."),
  isbn: z.string().optional().describe("ISBN-10 or ISBN-13."),
  published_year: z.number().int().min(1000).max(2100).optional().describe("First publication year."),
  page_count: z.number().int().positive().max(10000).optional().describe("Page count."),
  category: BookCategorySchema.optional().describe(
    "Top-level category: 'fiction' or 'nonfiction' (auto-inferred from genres if omitted)."
  ),
  genres: z.array(z.string()).optional().describe("Genre tags (e.g., ['sci-fi', 'literary'] or ['history', 'economics'])."),
  status: BookStatusSchema.optional().describe(
    "Reading status: want_to_read, reading, finished, dnf (did not finish), or passed (declined recommendation)."
  ),
  started_at: z.string().optional().describe("ISO date YYYY-MM-DD when reading started."),
  finished_at: z.string().optional().describe("ISO date YYYY-MM-DD when finished or DNF'd."),
  dnf_page: z.number().int().nonnegative().optional().describe("Page number where user stopped (for dnf)."),
  dnf_reason: z.string().optional().describe("Why the user stopped reading (high-value anti-recommendation signal)."),
  pass_reason: z.string().optional().describe("Why the user declined a recommended book (for passed)."),
  new_session: z.boolean().optional().describe("Set true to log a fresh re-read session."),
  rating: z
    .number()
    .min(0.5)
    .max(5.0)
    .optional()
    .describe("Optional rating from 0.5 to 5.0 (half-stars supported)."),
  one_liner: z
    .string()
    .max(240)
    .optional()
    .describe("Short punchy takeaway (<= 240 chars) kept in recommendation summaries."),
  liked: z.array(z.string()).optional().describe("Specific things that worked (e.g., ['prose', 'atmosphere'])."),
  disliked: z.array(z.string()).optional().describe("Specific things that didn't work (e.g., ['rushed ending'])."),
  moods: z.array(z.string()).optional().describe("Mood/vibe tags (e.g., ['dreamy', 'bleak', 'fast-paced'])."),
  notes: z.string().optional().describe("Long-form journal thoughts, quotes, or spoilers (loaded on demand)."),
  skip_metadata_lookup: z
    .boolean()
    .optional()
    .describe("Set true to skip automatic Open Library/Google Books enrichment."),
};

export const AddThoughtInputSchema = {
  book_id: z.string().optional().describe("Existing book ID (or provide title + optional author)."),
  title: z.string().optional().describe("Book title to fuzzy-match in your library."),
  author: z.string().optional().describe("Optional author to disambiguate title matches."),
  rating: z.number().min(0.5).max(5.0).optional().describe("Rating from 0.5 to 5.0."),
  one_liner: z.string().max(240).optional().describe("Short punchy takeaway (<= 240 chars)."),
  liked: z.array(z.string()).optional().describe("What worked in this book."),
  disliked: z.array(z.string()).optional().describe("What didn't work in this book."),
  moods: z.array(z.string()).optional().describe("Mood/vibe tags."),
  notes: z.string().optional().describe("Full thoughts, quotes, or mid-read reactions."),
  replace_latest: z
    .boolean()
    .optional()
    .describe("If true, updates the most recent thought entry instead of appending a new one."),
};

export const GetRecommendationContextInputSchema = {
  category: BookCategorySchema.optional().describe(
    "Filter the Taste Dossier strictly to 'fiction' or 'nonfiction' so taste signals don't mix across categories."
  ),
  mood: z.string().optional().describe("Desired mood or vibe (e.g., 'cozy', 'bleak', 'fast-paced')."),
  genre: z.string().optional().describe("Desired genre or topic (e.g., 'sci-fi', 'history')."),
  max_pages: z.number().int().positive().optional().describe("Optional maximum page count constraint."),
  seed_book: z
    .string()
    .optional()
    .describe("Optional title of a book in the library to anchor 'something like X' recommendations."),
  prefer_tbr_only: z
    .boolean()
    .optional()
    .describe("If true, emphasize choosing from the user's want_to_read shelf."),
  exclude_authors: z
    .array(z.string())
    .optional()
    .describe("Authors to exclude from recommendations."),
};

export const SearchLibraryInputSchema = {
  query: z.string().optional().describe("Full-text search query across titles, authors, tags, and notes."),
  category: BookCategorySchema.optional().describe("Filter by top-level category ('fiction' or 'nonfiction')."),
  status: BookStatusSchema.optional().describe("Filter by reading status."),
  min_rating: z.number().min(0.5).max(5.0).optional().describe("Minimum rating filter."),
  max_rating: z.number().min(0.5).max(5.0).optional().describe("Maximum rating filter."),
  genre: z.string().optional().describe("Filter by genre substring."),
  mood: z.string().optional().describe("Filter by mood tag substring."),
  author: z.string().optional().describe("Filter by author name substring."),
  sort: z.enum(["recent", "rating", "title"]).optional().describe("Sort order (default: relevance for query, else recent)."),
  limit: z.number().int().min(1).max(50).optional().describe("Max results to return (default 20, max 50)."),
};

export const GetBookInputSchema = {
  book_id: z.string().optional().describe("Book ID (or provide title + optional author)."),
  title: z.string().optional().describe("Book title to fuzzy-match."),
  author: z.string().optional().describe("Optional author to disambiguate."),
  isbn: z.string().optional().describe("Optional ISBN."),
};

export const ManageTasteRulesInputSchema = {
  action: z.enum(["list", "add", "remove"]).describe("Action to perform on persistent taste rules."),
  category: z
    .enum(["like", "dislike", "constraint"])
    .optional()
    .describe("Rule category when adding: like, dislike, or constraint (default: constraint)."),
  scope: TasteRuleScopeSchema.optional().describe(
    "Which books this rule applies to: 'all' (default), 'fiction', or 'nonfiction'."
  ),
  rule: z.string().optional().describe("Rule statement when adding or removing by exact text."),
  rule_id: z.string().optional().describe("Rule ID when removing."),
};

export const LookupBookMetadataInputSchema = {
  query: z.string().optional().describe("General search string (e.g., 'Piranesi Susanna Clarke')."),
  title: z.string().optional().describe("Book title."),
  author: z.string().optional().describe("Author name."),
  isbn: z.string().optional().describe("ISBN-10 or ISBN-13."),
  limit: z.number().int().min(1).max(10).optional().describe("Max candidates to return (default 5)."),
};
