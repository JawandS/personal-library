import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client.js";
import { logBook } from "../src/services/library.js";
import { resolveBook } from "../src/services/resolver.js";
import type { MetadataLookupClient } from "../src/services/metadata.js";

const noopMetadata: MetadataLookupClient = {
  async lookup() {
    return [];
  },
};

describe("fuzzy book resolver", () => {
  it("matches titles ignoring punctuation, casing, and leading articles", async () => {
    const db = openDatabase(":memory:");
    try {
      const created = await logBook(db, noopMetadata, {
        title: "The Three-Body Problem",
        author: "Cixin Liu",
        status: "finished",
        skip_metadata_lookup: true,
      });
      expect(created.status).toBe("ok");

      const exactNorm = resolveBook(db, { title: "three body problem" });
      expect(exactNorm.kind).toBe("matched");
      if (exactNorm.kind === "matched") {
        expect(exactNorm.book.title).toBe("The Three-Body Problem");
      }

      const typo = resolveBook(db, { title: "Three-Body Problm", author: "Liu" });
      expect(typo.kind).toBe("matched");
    } finally {
      db.close();
    }
  });

  it("flags ambiguity when multiple books share the same title and disambiguates by author or id", async () => {
    const db = openDatabase(":memory:");
    try {
      const first = await logBook(db, noopMetadata, {
        title: "Foundation",
        author: "Isaac Asimov",
        status: "finished",
        skip_metadata_lookup: true,
      });
      const second = await logBook(db, noopMetadata, {
        title: "Foundation",
        author: "Peter Ackroyd",
        status: "want_to_read",
        skip_metadata_lookup: true,
      });
      expect(first.status).toBe("ok");
      expect(second.status).toBe("ok");

      const ambiguous = resolveBook(db, { title: "Foundation" });
      expect(ambiguous.kind).toBe("ambiguous");
      if (ambiguous.kind === "ambiguous") {
        expect(ambiguous.candidates).toHaveLength(2);
      }

      const byAuthor = resolveBook(db, { title: "Foundation", author: "Asimov" });
      expect(byAuthor.kind).toBe("matched");
      if (byAuthor.kind === "matched") {
        expect(byAuthor.book.author).toBe("Isaac Asimov");
      }

      if (second.status === "ok") {
        const byId = resolveBook(db, { book_id: second.book.book_id });
        expect(byId.kind).toBe("matched");
        if (byId.kind === "matched") {
          expect(byId.book.author).toBe("Peter Ackroyd");
        }
      }
    } finally {
      db.close();
    }
  });

  it("deduplicates by ISBN even when title spelling differs", async () => {
    const db = openDatabase(":memory:");
    try {
      await logBook(db, noopMetadata, {
        title: "Piranesi",
        author: "Susanna Clarke",
        isbn: "978-1-63557-563-7",
        status: "finished",
        skip_metadata_lookup: true,
      });

      const resolved = resolveBook(db, { isbn: "9781635575637", title: "Piranesi (Hardcover)" });
      expect(resolved.kind).toBe("matched");
      if (resolved.kind === "matched") {
        expect(resolved.book.title).toBe("Piranesi");
      }
    } finally {
      db.close();
    }
  });

  it("does not conflate distinct numbered volumes in a series", async () => {
    const db = openDatabase(":memory:");
    try {
      await logBook(db, noopMetadata, {
        title: "Mistborn 1",
        author: "Brandon Sanderson",
        status: "finished",
        skip_metadata_lookup: true,
      });

      const vol2 = resolveBook(db, { title: "Mistborn 2", author: "Brandon Sanderson" });
      expect(vol2.kind).toBe("not_found");
    } finally {
      db.close();
    }
  });
});
