import { describe, expect, it, vi } from "vitest";
import type { ActivityInboxItem, AgentsServerFrame, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { emptyComputerInbox, summarizeInbox } from "../../../packages/ui/src/agents/inbox-model";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const counts = (open: number, seq = 5): InboxCounts => ({ needsYou: open, open, byFilter: { all: open, agents: open, rabbits: 0, computers: 0 }, seq });
const item = (id: string): ActivityInboxItem => ({
  id, source: "terminal", sourceRef: `w1:${id}`, kind: "question", state: "open", revision: 1, title: id, preview: null, harness: null,
  computerId: "main", target: { kind: "none" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
  seq: 1, createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
} as unknown as ActivityInboxItem);

// Fault detected (Codex round 2 P2): the store never followed nextCursor (an older approval past
// the first page was stranded) and the empty state said "caught up" for an offline computer.
describe("inbox pages and the empty state", () => {
  it("follows nextCursor so items beyond the first page load", async () => {
    const list = vi.fn(async (query: { cursor?: string }) => (query.cursor
      ? { items: [item("old")], nextCursor: null, counts: counts(2) }
      : { items: [item("new")], nextCursor: "page-2", counts: counts(2) }));
    const client = {
      inbox: { list }, nodes: { list: vi.fn(async () => []) },
      stream: { open: (input: { onFrame(frame: AgentsServerFrame): void }) => { void input; return { send: () => undefined, close: () => undefined }; } },
    } as unknown as AgentsClient;
    const store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main", client }] });
    store.start();
    await vi.waitFor(() => expect(Object.keys(store.getSnapshot()[0]!.items).sort()).toEqual(["new", "old"]));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2" }));
    store.stop();
  });

  it("never says caught up for an offline computer or one whose counts show open items", () => {
    const ready = { ...emptyComputerInbox("main", "Main"), status: "ready" as const, counts: counts(0), answeredAt: 1 };
    expect(summarizeInbox([{ ...ready, connection: "live" }])).toMatchObject({ kind: "caught_up" });
    expect(summarizeInbox([{ ...ready, connection: "offline" }]).kind).not.toBe("caught_up");
    expect(summarizeInbox([{ ...ready, connection: "live", counts: counts(3) }]).kind).not.toBe("caught_up");
  });
});
