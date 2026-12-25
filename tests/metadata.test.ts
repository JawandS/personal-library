import { describe, expect, it } from "vitest";
import { createMetadataClient } from "../src/services/metadata.js";

describe("metadata lookup client", () => {
  it("normalizes Open Library results when available", async () => {
    const client = createMetadataClient({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            docs: [
              {
                title: "Piranesi",
                author_name: ["Susanna Clarke"],
                first_publish_year: 2020,
                number_of_pages_median: 272,
                isbn: ["9781635575637"],
                subject: ["Fantasy", "Labyrinths"],
                first_sentence: ["The Beauty of the House is immeasurable."],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )) as typeof fetch,
    });

    const results = await client.lookup({ title: "Piranesi" });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      title: "Piranesi",
      author: "Susanna Clarke",
      published_year: 2020,
      page_count: 272,
      isbn: "9781635575637",
      source: "open_library",
    });
  });

  it("falls back to Google Books when Open Library returns empty and degrades cleanly on failure", async () => {
    let calls = 0;
    const client = createMetadataClient({
      fetchImpl: (async (input: string | URL | Request) => {
        calls++;
        const url = String(input);
        if (url.includes("openlibrary.org")) {
          return new Response(JSON.stringify({ docs: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                volumeInfo: {
                  title: "Solaris",
                  authors: ["Stanislaw Lem"],
                  publishedDate: "1961-01-01",
                  pageCount: 224,
                  categories: ["Science Fiction"],
                  industryIdentifiers: [{ type: "ISBN_13", identifier: "9780156027601" }],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });

    const results = await client.lookup({ title: "Solaris" });
    expect(calls).toBe(2);
    expect(results[0]).toMatchObject({
      title: "Solaris",
      author: "Stanislaw Lem",
      published_year: 1961,
      page_count: 224,
      source: "google_books",
    });

    const failingClient = createMetadataClient({
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as typeof fetch,
    });
    expect(await failingClient.lookup({ title: "Anything" })).toEqual([]);
  });
});
