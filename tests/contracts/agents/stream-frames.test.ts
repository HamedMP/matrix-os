import { describe, expect, it } from "vitest";
import {
  AGENTS_STREAM_MAX_CLIENT_FRAME_BYTES, inboxPill, isNeedsYou, InboxKindSchema, InboxActRequestSchema,
  parseAgentsClientFrame, parseAgentsServerFrame,
} from "@matrix-os/contracts/agents-orchestration";

describe("agents stream frames", () => {
  it("accepts the client frames and rejects malformed, oversized or unknown ones", () => {
    expect(parseAgentsClientFrame('{"type":"ping"}')).toEqual({ type: "ping" });
    expect(parseAgentsClientFrame('{"type":"resume","cursor":42}')).toEqual({ type: "resume", cursor: 42 });
    for (const raw of ["{", '{"type":"resume","cursor":-1}', '{"type":"resume"}', '{"type":"ping","extra":1}', '{"type":"approve"}', 42, null]) {
      expect(parseAgentsClientFrame(raw), String(raw)).toBeNull();
    }
    expect(parseAgentsClientFrame(`{"type":"ping","pad":"${"x".repeat(AGENTS_STREAM_MAX_CLIENT_FRAME_BYTES)}"}`)).toBeNull();
  });

  it("rejects an inbox event whose payload is not an item", () => {
    const frame = { type: "event", seq: 3, event: { type: "inbox.item.upserted", subjectKind: "inbox_item", subjectId: "x", revision: 1, at: "2026-12-08T00:00:00Z", payload: { item: { id: "nope" } } } };
    expect(parseAgentsServerFrame(JSON.stringify(frame))).toBeNull();
    expect(parseAgentsServerFrame('{"type":"resync_required","seq":4}')).toEqual({ type: "resync_required", seq: 4 });
    expect(parseAgentsServerFrame("not json")).toBeNull();
  });

  it("derives pills from kinds; namespaced kinds from other sources ask for the person", () => {
    expect(inboxPill("approval")).toBe("needs_you");
    expect(inboxPill("failed")).toBe("failed");
    expect(inboxPill("done")).toBe("done");
    expect(inboxPill("store.review")).toBe("needs_you");
    expect(isNeedsYou("stalled")).toBe(true);
    expect(isNeedsYou("done")).toBe(false);
    expect(inboxPill("agents.maybe_input")).toBe("info");
    expect(isNeedsYou("agents.maybe_input")).toBe(false);
    expect(isNeedsYou("agents.auth")).toBe(true);
    expect(isNeedsYou("agents.out_of_usage")).toBe(true);
    expect(InboxActRequestSchema.safeParse({ type: "not_blocked", baseRevision: 1 }).success).toBe(true);
    expect(InboxKindSchema.safeParse("Store.Review").success).toBe(false);
    expect(InboxActRequestSchema.safeParse({ type: "dismiss", baseRevision: 0 }).success).toBe(false);
  });
});
