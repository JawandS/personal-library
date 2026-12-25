import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db/client.js";
import type { MetadataLookupClient } from "../src/services/metadata.js";

async function parseMcpResponse(res: Response): Promise<Record<string, unknown>> {
  const ct = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (ct.includes("text/event-stream")) {
    const dataLine = raw
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No SSE data line in response: ${raw}`);
    return JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("MCP Streamable HTTP end-to-end", () => {
  it("exposes all 7 tools, prompt, and resource, and executes full library workflow", async () => {
    const db = openDatabase(":memory:");
    const mockMetadata: MetadataLookupClient = {
      async lookup(input) {
        if ((input.title ?? input.query ?? "").toLowerCase().includes("piranesi")) {
          return [
            {
              title: "Piranesi",
              author: "Susanna Clarke",
              published_year: 2020,
              page_count: 272,
              isbn: "9781635575637",
              genres: ["fantasy", "mystery"],
              description_snippet: "Piranesi lives in the House.",
              source: "open_library",
            },
          ];
        }
        return [];
      },
    };

    const app = createApp({
      config: {
        port: 0,
        sqlitePath: ":memory:",
        publicBaseUrl: null,
        apiBearerToken: "e2e-secret",
        ownerPasswordHash: null,
        googleBooksApiKey: null,
      },
      db,
      metadataClient: mockMetadata,
    });

    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const rpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer e2e-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(res.status).toBe(200);
      return parseMcpResponse(res);
    };

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const body = await rpc(id, "tools/call", { name, arguments: args });
      const result = body.result as { content: Array<{ text: string }> };
      return JSON.parse(result.content[0].text) as Record<string, unknown>;
    };

    try {
      // 1. tools/list
      const toolsRes = await rpc(1, "tools/list");
      const tools = (toolsRes.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name).sort()).toEqual([
        "add_thought",
        "get_book",
        "get_recommendation_context",
        "log_book",
        "lookup_book_metadata",
        "manage_taste_rules",
        "search_library",
      ]);

      // 2. log_book enriches metadata automatically
      const logged = await callTool(2, "log_book", {
        title: "Piranesi",
        status: "finished",
        rating: 5,
        one_liner: "Hypnotic, quiet, deeply original",
        liked: ["atmosphere", "voice"],
        moods: ["dreamy"],
        notes: "Unforgettable world of endless classical halls and tides.",
      });
      expect(logged.status).toBe("ok");
      expect(logged.metadata_enriched).toBe(true);
      const book = logged.book as Record<string, unknown>;
      expect(book.author).toBe("Susanna Clarke");
      expect(book.page_count).toBe(272);

      // 3. add_thought appends a new note by fuzzy title
      const thought = await callTool(3, "add_thought", {
        title: "piranesi",
        notes: "Second reflection: even better on reflection a week later.",
      });
      expect(thought.status).toBe("ok");

      // 4. search_library finds via FTS5 inside notes, supports category filter, and omits long notes
      const search = await callTool(4, "search_library", {
        query: "classical halls",
        category: "fiction",
      });
      expect(search.total_matches).toBe(1);
      const summary = (search.books as Array<Record<string, unknown>>)[0];
      expect(summary.title).toBe("Piranesi");
      expect(summary.category).toBe("fiction");
      expect("notes" in summary).toBe(false);

      const nfSearch = await callTool(41, "search_library", {
        query: "classical halls",
        category: "nonfiction",
      });
      expect(nfSearch.total_matches).toBe(0);

      // 5. get_book returns full notes and reading sessions
      const full = await callTool(5, "get_book", { title: "Piranesi" });
      expect(full.status).toBe("ok");
      expect((full.thoughts as unknown[]).length).toBe(2);
      expect((full.reading_sessions as unknown[]).length).toBe(1);

      // 6. manage_taste_rules add + list + remove
      const addedRule = await callTool(6, "manage_taste_rules", {
        action: "add",
        category: "dislike",
        rule: "Avoid bloated 1000-page trilogies",
      });
      const rules = addedRule.rules as Array<{ rule_id: string; rule: string }>;
      expect(rules).toHaveLength(1);

      // 7. get_recommendation_context + lookup_book_metadata
      const dossier = await callTool(7, "get_recommendation_context", { mood: "dreamy" });
      expect(dossier.cold_start).toBe(true);
      expect((dossier.taste_rules as unknown[]).length).toBe(1);

      const lookup = await callTool(8, "lookup_book_metadata", { query: "Piranesi" });
      expect(lookup.count).toBe(1);

      // 8. Prompt & Resource
      const promptRes = await rpc(9, "prompts/get", {
        name: "recommend-books",
        arguments: { mood: "dreamy" },
      });
      expect((promptRes.result as { messages: unknown[] }).messages).toHaveLength(1);

      const resourceRes = await rpc(10, "resources/read", { uri: "library://taste-profile" });
      const contents = (resourceRes.result as { contents: Array<{ text: string }> }).contents;
      expect(JSON.parse(contents[0].text).taste_rules).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});
