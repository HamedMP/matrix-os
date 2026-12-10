import { describe, expect, it } from "vitest";

import { offlineRowDetail, phoneOfflineView, updatedAgo } from "../../packages/contracts/src/mobile-offline.js";

const NOW = Date.parse("2026-12-10T09:41:00.000Z");

describe("M2.12 Phone offline (Figma 3216:2452)", () => {
  it("says how long ago the last update was", () => {
    expect(updatedAgo(NOW - 20_000, NOW)).toBe("just now");
    expect(updatedAgo(NOW - 2 * 60_000, NOW)).toBe("2 min ago");
    expect(updatedAgo(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
    expect(updatedAgo(null, NOW)).toBeNull();
  });

  it("names the screen offline with the last update, and a banner that keeps what is shown", () => {
    expect(phoneOfflineView(NOW - 2 * 60_000, NOW)).toEqual({
      subtitle: "Offline · last update 2 min ago",
      banner: "You're offline · showing last known state",
    });
    expect(phoneOfflineView(null, NOW).subtitle).toBe("Offline");
  });

  it("asks to approve once back online, and marks other rows' status as of the last update", () => {
    expect(offlineRowDetail({ status: "needs_you" }, "ux-pass · codex", NOW - 2 * 60_000, NOW)).toBe("Approve when you're back online");
    expect(offlineRowDetail({ status: "working" }, "matrix-os", NOW - 2 * 60_000, NOW)).toBe("matrix-os · status from 2 min ago");
    expect(offlineRowDetail({ status: "working" }, "", NOW - 2 * 60_000, NOW)).toBe("status from 2 min ago");
    expect(offlineRowDetail({ status: "idle" }, "matrix-os", null, NOW)).toBe("matrix-os");
  });
});
