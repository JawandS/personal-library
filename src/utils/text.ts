import crypto from "node:crypto";

export function createId(prefix: string): string {
  const ts = Date.now().toString(36).padStart(9, "0");
  const rand = crypto.randomBytes(6).toString("base64url").slice(0, 8);
  return `${prefix}_${ts}${rand}`;
}

export function normalizeText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeTitle(title: string): string {
  const norm = normalizeText(title);
  return norm.replace(/^(the|a|an)\s+/, "").trim() || norm;
}

export function normalizeAuthor(author: string | undefined | null): string {
  if (!author) return "";
  return normalizeText(author);
}

export function normalizeIsbn(isbn: string | undefined | null): string | null {
  if (!isbn) return null;
  const cleaned = isbn.replace(/[^0-9xX]/g, "").toUpperCase();
  if (cleaned.length !== 10 && cleaned.length !== 13) return null;
  return cleaned;
}

export function normalizeStringList(items: string[] | undefined | null): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }

  return prev[b.length];
}

export function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  const editSim = 1 - levenshteinDistance(a, b) / maxLen;

  const tokensA = new Set(a.split(" ").filter(Boolean));
  const tokensB = new Set(b.split(" ").filter(Boolean));
  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union === 0 ? 0 : intersection / union;

  return Math.max(editSim, jaccard * 0.95);
}

export function mergeUnique(existing: string[], incoming: string[]): string[] {
  return normalizeStringList([...existing, ...incoming]);
}

const NONFICTION_HINTS = [
  "non-fiction",
  "nonfiction",
  "non fiction",
  "biography",
  "autobiography",
  "memoir",
  "history",
  "economics",
  "business",
  "finance",
  "investing",
  "psychology",
  "philosophy",
  "politics",
  "sociology",
  "anthropology",
  "self-help",
  "self help",
  "true crime",
  "journalism",
  "essay",
  "essays",
  "technology",
  "programming",
  "computer science",
  "mathematics",
  "physics",
  "biology",
  "neuroscience",
  "medicine",
  "health",
  "cooking",
  "cookbook",
  "travelogue",
  "architecture",
  "design",
  "management",
  "leadership",
  "startup",
  "religion",
  "theology",
  "reference",
  "science",
];

const FICTION_HINTS = [
  "fiction",
  "novel",
  "novella",
  "sci-fi",
  "scifi",
  "science fiction",
  "fantasy",
  "mystery",
  "thriller",
  "horror",
  "romance",
  "literary",
  "dystopia",
  "dystopian",
  "cyberpunk",
  "speculative",
  "magical realism",
  "short stories",
  "detective",
  "crime",
  "suspense",
  "adventure",
  "western",
  "satire",
  "poetry",
  "drama",
  "manga",
  "graphic novel",
];

export function inferBookCategory(
  genres: string[] | undefined | null
): "fiction" | "nonfiction" | null {
  if (!genres || genres.length === 0) return null;
  let fictionScore = 0;
  let nonfictionScore = 0;

  for (const raw of genres) {
    const g = raw.toLowerCase().trim();
    if (!g) continue;

    // Explicit non-fiction check first so "non-fiction" never scores as "fiction"
    if (g.includes("non-fiction") || g.includes("nonfiction") || g.includes("non fiction")) {
      nonfictionScore += 3;
      continue;
    }
    if (g.includes("science fiction") || g.includes("historical fiction")) {
      fictionScore += 3;
      continue;
    }

    if (FICTION_HINTS.some((h) => g.includes(h))) {
      fictionScore += 1;
    }
    if (NONFICTION_HINTS.some((h) => g.includes(h))) {
      nonfictionScore += 1;
    }
  }

  if (fictionScore === 0 && nonfictionScore === 0) return null;
  if (fictionScore > nonfictionScore) return "fiction";
  if (nonfictionScore > fictionScore) return "nonfiction";
  return null;
}
