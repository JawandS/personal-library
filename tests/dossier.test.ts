import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client.js";
import { buildRecommendationContext } from "../src/services/dossier.js";
import { logBook, manageTasteRules } from "../src/services/library.js";
import type { MetadataLookupClient } from "../src/services/metadata.js";

const noopMetadata: MetadataLookupClient = {
  async lookup() {
    return [];
  },
};

describe("Taste Dossier builder", () => {
  it("detects cold start when fewer than 3 rated finished books exist", () => {
    const db = openDatabase(":memory:");
    try {
      const dossier = buildRecommendationContext(db, {});
      expect(dossier.cold_start).toBe(true);
      expect(dossier.guidance.some((g) => g.toLowerCase().includes("cold start"))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("boosts mood/genre anchors, includes DNFs and passed anti-anchors, and respects exclusions", async () => {
    const db = openDatabase(":memory:");
    try {
      manageTasteRules(db, {
        action: "add",
        category: "constraint",
        rule: "Prefer novels under 350 pages right now",
      });

      await logBook(db, noopMetadata, {
        title: "Piranesi",
        author: "Susanna Clarke",
        genres: ["fantasy", "literary"],
        page_count: 272,
        status: "finished",
        rating: 5,
        one_liner: "Dreamy labyrinthine mystery with unforgettable voice",
        liked: ["atmosphere", "prose"],
        moods: ["dreamy", "mysterious"],
        notes: "The statues in the House felt alive throughout every journal entry.",
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "Project Hail Mary",
        author: "Andy Weir",
        genres: ["sci-fi"],
        page_count: 496,
        status: "finished",
        rating: 4.5,
        one_liner: "Joyful problem-solving space adventure",
        liked: ["pacing", "science"],
        moods: ["upbeat", "fast-paced"],
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "The Left Hand of Darkness",
        author: "Ursula K. Le Guin",
        genres: ["sci-fi", "literary"],
        page_count: 304,
        status: "finished",
        rating: 5,
        one_liner: "Sparse, chilly anthropological masterpiece",
        liked: ["prose", "worldbuilding"],
        moods: ["bleak", "dreamy"],
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "Atlas Shrugged",
        author: "Ayn Rand",
        genres: ["fiction"],
        page_count: 1168,
        status: "dnf",
        dnf_page: 120,
        dnf_reason: "Way too preachy and bloated",
        disliked: ["monologues", "bloated"],
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "The Way of Kings",
        author: "Brandon Sanderson",
        genres: ["fantasy"],
        page_count: 1007,
        status: "passed",
        pass_reason: "Too long for right now",
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "A Short Stay in Hell",
        author: "Steven L. Peck",
        genres: ["literary", "fantasy"],
        page_count: 110,
        status: "want_to_read",
        skip_metadata_lookup: true,
      });

      await logBook(db, noopMetadata, {
        title: "Dune",
        author: "Frank Herbert",
        genres: ["sci-fi"],
        page_count: 688,
        status: "want_to_read",
        skip_metadata_lookup: true,
      });

      const dossier = buildRecommendationContext(db, {
        mood: "dreamy",
        genre: "sci-fi",
        max_pages: 350,
        seed_book: "Piranesi",
      });

      expect(dossier.cold_start).toBe(false);
      expect(dossier.taste_rules).toHaveLength(1);
      expect(dossier.seed_book_focus?.title).toBe("Piranesi");
      expect(dossier.seed_book_focus?.note_snippet).toContain("statues");

      // The Left Hand of Darkness matches BOTH mood=dreamy and genre=sci-fi so it should rank #1
      expect(dossier.anchor_favorites[0].title).toBe("The Left Hand of Darkness");

      // Anti-anchors include both DNF and passed
      expect(dossier.anti_anchors.map((a) => a.title)).toContain("Atlas Shrugged");
      expect(dossier.anti_anchors.map((a) => a.title)).toContain("The Way of Kings");

      // Exclusion list includes finished, dnf, passed - never want_to_read
      expect(dossier.already_tracked.some((s) => s.startsWith("Piranesi"))).toBe(true);
      expect(dossier.already_tracked.some((s) => s.startsWith("Atlas Shrugged"))).toBe(true);
      expect(dossier.already_tracked.some((s) => s.startsWith("The Way of Kings"))).toBe(true);
      expect(dossier.already_tracked.some((s) => s.startsWith("Dune"))).toBe(false);

      // TBR filters out Dune (688 pages > 350) and non-sci-fi
      expect(dossier.tbr_candidates).toHaveLength(0);

      // Without genre filter, A Short Stay in Hell (110 pages <= 350) appears in TBR
      const tbrDossier = buildRecommendationContext(db, { max_pages: 350 });
      expect(tbrDossier.tbr_candidates.map((b) => b.title)).toEqual(["A Short Stay in Hell"]);
    } finally {
      db.close();
    }
  });

  it("caps exclusion list cleanly and stays compact when library has > 400 books", async () => {
    const db = openDatabase(":memory:");
    try {
      for (let i = 0; i < 420; i++) {
        await logBook(db, noopMetadata, {
          title: `Book Number ${i}`,
          author: `Author ${i}`,
          status: "finished",
          rating: 4,
          one_liner: `Solid read #${i}`,
          skip_metadata_lookup: true,
        });
      }

      const dossier = buildRecommendationContext(db, {});
      expect(dossier.anchor_favorites.length).toBeLessThanOrEqual(10);
      expect(dossier.already_tracked.length).toBe(400);
      expect(dossier.exclusion_list_truncated).toBe(true);
    } finally {
      db.close();
    }
  });
});
