import { describe, expect, it } from "vitest";
import { StoreSearchQuerySchema, storeFilterMatchFields } from "../../../packages/contracts/src/store/index.js";

// Codex r6 P1-3 (round 7). Outcome: picking "Works with Google Drive" in Discover lists every app
// that works with Google Drive. Fault: the route required text, so the chip sent the service's
// label as text and an app that names the integration "Drive" was left out.
describe("store search query: filters without text", () => {
  it("accepts a works-with or category filter with no text, and reads absent text as empty", () => {
    expect(StoreSearchQuerySchema.parse({ worksWith: "google_drive" })).toEqual({ q: "", worksWith: ["google_drive"] });
    expect(StoreSearchQuerySchema.parse({ q: "", category: "money" })).toEqual({ q: "", category: "money" });
    expect(StoreSearchQuerySchema.parse({ q: "   ", worksWith: "gmail,stripe", cursor: "abc" })).toEqual({ q: "", worksWith: ["gmail", "stripe"], cursor: "abc" });
  });

  it("still rejects a search with neither text nor a filter", () => {
    for (const empty of [{}, { q: "" }, { q: "   " }, { worksWith: "" }, { worksWith: " , " }, { q: "", match: "any" }, { cursor: "abc" }, { orgOnly: "1" }]) {
      expect(StoreSearchQuerySchema.safeParse(empty).success, JSON.stringify(empty)).toBe(false);
    }
  });

  it("keeps the text and filter bounds", () => {
    expect(StoreSearchQuerySchema.safeParse({ q: "a".repeat(101), worksWith: "gmail" }).success).toBe(false);
    expect(StoreSearchQuerySchema.safeParse({ worksWith: Array.from({ length: 9 }, (_, i) => `s${i}`).join(",") }).success).toBe(false);
    expect(StoreSearchQuerySchema.safeParse({ worksWith: "Google Drive" }).success).toBe(false);
    expect(StoreSearchQuerySchema.parse({ q: " mail " })).toEqual({ q: "mail" });
  });

  it("a filter-only result says which filtered fields it matched on", () => {
    expect(storeFilterMatchFields({ category: "money", worksWith: ["stripe"] })).toEqual(["category", "integrations"]);
    expect(storeFilterMatchFields({ worksWith: ["stripe"] })).toEqual(["integrations"]);
    expect(storeFilterMatchFields({ category: "money", worksWith: [] })).toEqual(["category"]);
  });
});
