import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { buildRecommendationContext } from "../services/dossier.js";
import {
  addThought,
  getBook,
  logBook,
  manageTasteRules,
  searchLibrary,
} from "../services/library.js";
import { createMetadataClient, type MetadataLookupClient } from "../services/metadata.js";
import { APP_VERSION } from "../version.js";
import {
  AddThoughtInputSchema,
  GetBookInputSchema,
  GetRecommendationContextInputSchema,
  LogBookInputSchema,
  LookupBookMetadataInputSchema,
  ManageTasteRulesInputSchema,
  SearchLibraryInputSchema,
} from "./schemas.js";

export interface CreateMcpServerDeps {
  db: Db;
  metadataClient?: MetadataLookupClient;
}

function jsonText(payload: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function createMcpServer(deps: CreateMcpServerDeps): McpServer {
  const { db } = deps;
  const metadataClient = deps.metadataClient ?? createMetadataClient();

  const server = new McpServer({
    name: "personal-library-mcp",
    version: APP_VERSION,
  });

  // 1. log_book
  server.registerTool(
    "log_book",
    {
      title: "Log or Update Book",
      description:
        "Add a book or update its reading status (want_to_read, reading, finished, dnf, passed), reading session dates, and optional rating/thoughts in one call. Fuzzy-matches existing books by title/author to avoid duplicates and auto-enriches missing metadata.",
      inputSchema: LogBookInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      const result = await logBook(db, metadataClient, args);
      return jsonText(result);
    }
  );

  // 2. add_thought
  server.registerTool(
    "add_thought",
    {
      title: "Add Book Thought",
      description:
        "Record mid-read reactions, quotes, ratings, liked/disliked tags, or post-read reflections for a book in your library (matched by book_id or fuzzy title).",
      inputSchema: AddThoughtInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = addThought(db, args);
      return jsonText(result);
    }
  );

  // 3. get_recommendation_context
  server.registerTool(
    "get_recommendation_context",
    {
      title: "Get Recommendation Context (Taste Dossier)",
      description:
        "Call this FIRST whenever the user asks for book recommendations. Returns a compact Taste Dossier with active taste rules, anchor favorites, DNF/passed anti-anchors, recent reads, TBR candidates, and an exclusion list of already-tracked books.",
      inputSchema: GetRecommendationContextInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const dossier = buildRecommendationContext(db, args);
      return jsonText(dossier);
    }
  );

  // 4. search_library
  server.registerTool(
    "search_library",
    {
      title: "Search Library",
      description:
        "Search and filter books in your personal library using full-text search (titles, authors, tags, notes) and structured filters (status, rating, genre, mood, author). Returns compact summaries without long notes.",
      inputSchema: SearchLibraryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = searchLibrary(db, args);
      return jsonText(result);
    }
  );

  // 5. get_book
  server.registerTool(
    "get_book",
    {
      title: "Get Full Book Details",
      description:
        "Fetch the complete record for a single book (matched by book_id, ISBN, or fuzzy title), including all thoughts, full notes, and reading sessions.",
      inputSchema: GetBookInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = getBook(db, args);
      return jsonText(result);
    }
  );

  // 6. manage_taste_rules
  server.registerTool(
    "manage_taste_rules",
    {
      title: "Manage Taste Rules",
      description:
        "List, add, or remove persistent reading preferences (likes, dislikes, constraints like page limits or tropes) so every model remembers them across sessions.",
      inputSchema: ManageTasteRulesInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = manageTasteRules(db, args);
      return jsonText(result);
    }
  );

  // 7. lookup_book_metadata
  server.registerTool(
    "lookup_book_metadata",
    {
      title: "Lookup Book Metadata",
      description:
        "Query Open Library (with Google Books fallback) to verify real book titles, authors, publication years, page counts, ISBNs, and genres before recommending or logging.",
      inputSchema: LookupBookMetadataInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      const candidates = await metadataClient.lookup(args);
      return jsonText({ count: candidates.length, candidates });
    }
  );

  // Optional MCP Prompt: recommend-books
  server.registerPrompt(
    "recommend-books",
    {
      title: "Recommend Books",
      description: "Generate grounded book recommendations based on your personal library and taste profile.",
      argsSchema: {
        category: z.enum(["fiction", "nonfiction"]).optional().describe("Optional category: 'fiction' or 'nonfiction'."),
        mood: z.string().optional().describe("Optional mood or vibe you want right now."),
        constraints: z.string().optional().describe("Optional constraints (genre, length, pacing, etc.)."),
      },
    },
    async ({ category, mood, constraints }) => {
      const filters = [
        category ? `category="${category}"` : null,
        mood ? `mood="${mood}"` : null,
      ].filter(Boolean);
      const parts = [
        `Recommend 3-5 ${category ?? ""} books tailored specifically to my reading taste.`.replace(/\s+/g, " "),
        "First call `get_recommendation_context`" +
          (filters.length ? ` with ${filters.join(", ")}` : "") +
          " to inspect my Taste Dossier.",
        constraints ? `Additional constraints: ${constraints}` : null,
        "Cross-check every candidate against `already_tracked`, tie each pick to specific favorites/DNFs/taste_rules, verify uncertain page counts or authors with `lookup_book_metadata`, and offer to save my reactions via `log_book`.",
      ].filter(Boolean);

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: parts.join(" "),
            },
          },
        ],
      };
    }
  );

  // Optional MCP Resource: library://taste-profile
  server.registerResource(
    "taste-profile",
    "library://taste-profile",
    {
      title: "Personal Taste Profile",
      description: "Read-only JSON snapshot of your current Taste Dossier for book recommendations.",
      mimeType: "application/json",
    },
    async () => {
      const dossier = buildRecommendationContext(db, {});
      return {
        contents: [
          {
            uri: "library://taste-profile",
            mimeType: "application/json",
            text: JSON.stringify(dossier, null, 2),
          },
        ],
      };
    }
  );

  return server;
}
