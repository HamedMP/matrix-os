import { expect, it } from "vitest";
import { createBrainHarness, OWNER } from "./brain-test-support.js";

it("requests a fresh snapshot for a byte-heavy replay and still delivers the next live edit", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const path = `Inbox/${Array(4).fill("é".repeat(90)).join("/")}/Note.md`;
    const change = { type: "brain.note.changed", payload: { path, change: "updated", etag: null } } as const;
    await h.db.insertInto("brain_events")
      .values(Array.from({ length: 350 }, () => ({ owner_id: OWNER, ...change }))).execute();
    const response = await h.request("/events?after=0");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      expect((await reader.read()).value).toBe("event: resync_required\ndata: {}\n\n");
      expect((await reader.read()).value).toMatch(/^event: heartbeat\n/);
      const live = await h.brain.runtime!.events.append(OWNER, change);
      expect((await reader.read()).value).toBe(`event: brain\ndata: ${JSON.stringify(live)}\n\n`);
    } finally {
      await reader.cancel();
    }
  } finally {
    await h.close();
  }
});
