import { normalizeIsbn, normalizeStringList } from "../utils/text.js";

export interface BookMetadataCandidate {
  title: string;
  author: string;
  published_year: number | null;
  page_count: number | null;
  isbn: string | null;
  genres: string[];
  description_snippet: string | null;
  source: "open_library" | "google_books";
}

export interface MetadataLookupInput {
  query?: string;
  title?: string;
  author?: string;
  isbn?: string;
  limit?: number;
}

export interface MetadataLookupClient {
  lookup(input: MetadataLookupInput): Promise<BookMetadataCandidate[]>;
}

const DEFAULT_TIMEOUT_MS = 3000;

export function createMetadataClient(options?: {
  timeoutMs?: number;
  googleBooksApiKey?: string | null;
  fetchImpl?: typeof fetch;
}): MetadataLookupClient {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const googleBooksApiKey = options?.googleBooksApiKey ?? process.env.GOOGLE_BOOKS_API_KEY ?? null;
  const fetchFn = options?.fetchImpl ?? fetch;

  return {
    async lookup(input: MetadataLookupInput): Promise<BookMetadataCandidate[]> {
      const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);

      const olResults = await queryOpenLibrary(input, limit, timeoutMs, fetchFn);
      if (olResults.length > 0) {
        return olResults;
      }

      return queryGoogleBooks(input, limit, timeoutMs, googleBooksApiKey, fetchFn);
    },
  };
}

interface OpenLibraryDoc {
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  number_of_pages_median?: number;
  isbn?: string[];
  subject?: string[];
  first_sentence?: string[] | string;
}

async function queryOpenLibrary(
  input: MetadataLookupInput,
  limit: number,
  timeoutMs: number,
  fetchFn: typeof fetch
): Promise<BookMetadataCandidate[]> {
  try {
    const url = new URL("https://openlibrary.org/search.json");
    const normIsbn = normalizeIsbn(input.isbn);
    if (normIsbn) {
      url.searchParams.set("isbn", normIsbn);
    } else if (input.query?.trim()) {
      url.searchParams.set("q", input.query.trim());
    } else {
      if (input.title?.trim()) url.searchParams.set("title", input.title.trim());
      if (input.author?.trim()) url.searchParams.set("author", input.author.trim());
    }

    if (![...url.searchParams.keys()].length) return [];

    url.searchParams.set("limit", String(limit));
    url.searchParams.set(
      "fields",
      "title,author_name,first_publish_year,number_of_pages_median,isbn,subject,first_sentence"
    );

    const res = await fetchFn(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json", "User-Agent": "personal-library-mcp/1.0" },
    });
    if (!res.ok) return [];

    const data = (await res.json()) as { docs?: OpenLibraryDoc[] };
    const docs = Array.isArray(data.docs) ? data.docs : [];

    return docs
      .filter((doc): doc is OpenLibraryDoc & { title: string } => typeof doc.title === "string" && doc.title.trim().length > 0)
      .slice(0, limit)
      .map((doc) => {
        const isbn13 = doc.isbn?.find((code) => normalizeIsbn(code)?.length === 13);
        const isbnAny = isbn13 ?? doc.isbn?.find((code) => normalizeIsbn(code) !== null);
        const snippet = Array.isArray(doc.first_sentence)
          ? doc.first_sentence[0] ?? null
          : typeof doc.first_sentence === "string"
            ? doc.first_sentence
            : null;

        return {
          title: doc.title.trim(),
          author: doc.author_name?.[0]?.trim() ?? "",
          published_year: typeof doc.first_publish_year === "number" ? doc.first_publish_year : null,
          page_count: typeof doc.number_of_pages_median === "number" ? doc.number_of_pages_median : null,
          isbn: normalizeIsbn(isbnAny),
          genres: normalizeStringList((doc.subject ?? []).slice(0, 6)),
          description_snippet: snippet ? snippet.slice(0, 280) : null,
          source: "open_library" as const,
        };
      });
  } catch {
    return [];
  }
}

interface GoogleBooksVolume {
  volumeInfo?: {
    title?: string;
    authors?: string[];
    publishedDate?: string;
    pageCount?: number;
    categories?: string[];
    description?: string;
    industryIdentifiers?: Array<{ type?: string; identifier?: string }>;
  };
}

async function queryGoogleBooks(
  input: MetadataLookupInput,
  limit: number,
  timeoutMs: number,
  apiKey: string | null,
  fetchFn: typeof fetch
): Promise<BookMetadataCandidate[]> {
  try {
    const terms: string[] = [];
    const normIsbn = normalizeIsbn(input.isbn);
    if (normIsbn) {
      terms.push(`isbn:${normIsbn}`);
    } else if (input.query?.trim()) {
      terms.push(input.query.trim());
    } else {
      if (input.title?.trim()) terms.push(`intitle:${input.title.trim()}`);
      if (input.author?.trim()) terms.push(`inauthor:${input.author.trim()}`);
    }

    if (terms.length === 0) return [];

    const url = new URL("https://www.googleapis.com/books/v1/volumes");
    url.searchParams.set("q", terms.join(" "));
    url.searchParams.set("maxResults", String(limit));
    if (apiKey) url.searchParams.set("key", apiKey);

    const res = await fetchFn(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return [];

    const data = (await res.json()) as { items?: GoogleBooksVolume[] };
    const items = Array.isArray(data.items) ? data.items : [];

    return items
      .map((item) => item.volumeInfo)
      .filter((v): v is NonNullable<GoogleBooksVolume["volumeInfo"]> & { title: string } =>
        Boolean(v?.title && v.title.trim())
      )
      .slice(0, limit)
      .map((v) => {
        const yearMatch = v.publishedDate?.match(/^(\d{4})/);
        const isbn13 = v.industryIdentifiers?.find((id) => id.type === "ISBN_13")?.identifier;
        const isbn10 = v.industryIdentifiers?.find((id) => id.type === "ISBN_10")?.identifier;

        return {
          title: v.title.trim(),
          author: v.authors?.[0]?.trim() ?? "",
          published_year: yearMatch ? Number.parseInt(yearMatch[1], 10) : null,
          page_count: typeof v.pageCount === "number" && v.pageCount > 0 ? v.pageCount : null,
          isbn: normalizeIsbn(isbn13 ?? isbn10),
          genres: normalizeStringList((v.categories ?? []).slice(0, 6)),
          description_snippet: v.description ? v.description.slice(0, 280) : null,
          source: "google_books" as const,
        };
      });
  } catch {
    return [];
  }
}
