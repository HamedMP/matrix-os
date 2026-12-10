import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { describe, expect, it } from "vitest";
import { rankHits, type SearchHit } from "./SessionSearch";

const hit = (id: string, at: string, slot = "primary"): SearchHit => ({
  slot, where: slot === "primary" ? "Main computer" : "QA Laptop",
  record: { chat: { id, title: id, activityAt: at, updatedAt: at } } as unknown as CanonicalChatRecord,
});
const now = Date.parse("2026-12-10T03:00:00.000Z");

// Agent session search (3088:37386): results from every computer, newest first, inside the chosen range.
describe("session search ranking", () => {
  it("merges computers newest first", () => {
    const ranked = rankHits([hit("old", "2026-12-01T00:00:00.000Z"), hit("new", "2026-12-09T00:00:00.000Z", "owned-1"), hit("mid", "2026-12-05T00:00:00.000Z")], "30d", now);
    expect(ranked.map((entry) => entry.record.chat.id)).toEqual(["new", "mid", "old"]);
  });

  it("drops sessions outside the range", () => {
    expect(rankHits([hit("old", "2026-11-01T00:00:00.000Z"), hit("new", "2026-12-09T00:00:00.000Z")], "7d", now).map((entry) => entry.record.chat.id)).toEqual(["new"]);
    expect(rankHits([hit("old", "2020-01-01T00:00:00.000Z")], "any", now)).toHaveLength(1);
  });
});
