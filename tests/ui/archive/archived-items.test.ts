import { describe, expect, it } from "vitest";
import { ARCHIVED_SOURCE_LIMIT, mergeArchivedItems, type ArchivedItem } from "../../../packages/ui/src/chat/archived-items";

const item = (kind: ArchivedItem["kind"], id: string, archivedAt: string): ArchivedItem => ({
  id, kind, name: id, place: "main", archivedAt, restore: async () => undefined, deleteForever: async () => undefined,
});

describe("mergeArchivedItems", () => {
  // Fault: the Archived page lists one source after another instead of showing the newest archive first.
  it("orders chats, sessions and projects together, newest first", () => {
    const merged = mergeArchivedItems([
      [item("chat", "c1", "2026-12-01T00:00:00Z")],
      [item("session", "s1", "2026-12-03T00:00:00Z"), item("session", "s2", "2026-11-01T00:00:00Z")],
      [item("project", "p1", "2026-12-02T00:00:00Z")],
    ]);
    expect(merged.map((entry) => entry.id)).toEqual(["s1", "p1", "c1", "s2"]);
  });

  // Fault: one oversized source floods the page and the merge cost grows without bound.
  it("takes at most the source limit from each source", () => {
    const many = Array.from({ length: ARCHIVED_SOURCE_LIMIT + 20 }, (_, index) => item("chat", `c${index}`, "2026-12-01T00:00:00Z"));
    expect(mergeArchivedItems([many])).toHaveLength(ARCHIVED_SOURCE_LIMIT);
  });

  // Fault: a malformed date throws or scrambles the order of valid rows.
  it("puts items with an unreadable date last", () => {
    const merged = mergeArchivedItems([[item("chat", "bad", "not a date"), item("chat", "good", "2026-12-01T00:00:00Z")]]);
    expect(merged.map((entry) => entry.id)).toEqual(["good", "bad"]);
  });
});
