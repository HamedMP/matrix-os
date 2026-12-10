// Outcome: Web Studio's Chats rows show how long ago each chat changed ("1h"), as Figma 3b.2 `3036:826` does.
// Fault detected (fid-chat 23): chat rows showed no age, so recent and stale chats looked the same.
import { describe, expect, it } from "vitest";
import { webChats } from "../../shell/src/components/studio/web-studio-model";

describe("webChats", () => {
  it("newest first, each with its age as meta", () => {
    const now = Date.parse("2026-12-09T22:00:00Z");
    const rows = webChats([
      { id: "old", preview: "Plan my week", updatedAt: now - 3 * 3_600_000 },
      { id: "new", preview: "Research", updatedAt: now - 5 * 60_000 },
    ], 50, now);
    expect(rows.map((row) => [row.id, row.meta])).toEqual([["new", "5m"], ["old", "3h"]]);
  });
});
