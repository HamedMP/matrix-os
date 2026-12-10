import { describe, expect, it, vi } from "vitest";
import type { ActivityInboxItem, AgentsServerFrame, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const counts = (seq: number): InboxCounts => ({ needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq });
const item = (id: string, seq: number): ActivityInboxItem => ({
  id, source: "terminal", sourceRef: `w1:${id}`, kind: "question", state: "open", revision: 1, title: id, preview: null, harness: null,
  computerId: "main", target: { kind: "none" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
  seq, createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
} as unknown as ActivityInboxItem);

// Fault detected (Codex round 2 P1-8): after resync_required the client kept the larger of its
// old cursor and the snapshot's, so against a reset log it ignored every new event, and it never
// resumed the stream from the snapshot.
describe("inbox store resync", () => {
  it("adopts the snapshot cursor, resumes from it, and applies newer events", async () => {
    const sent: unknown[] = [];
    let onFrame!: (frame: AgentsServerFrame) => void;
    let snapshotSeq = 1_200;
    const client = {
      inbox: { list: vi.fn(async () => ({ items: [], nextCursor: null, counts: counts(snapshotSeq) })) },
      nodes: { list: vi.fn(async () => []) },
      stream: { open: (input: { onFrame(frame: AgentsServerFrame): void; onOpen?(): void }) => { onFrame = input.onFrame; input.onOpen?.(); return { send: (frame: unknown) => sent.push(frame), close: () => undefined }; } },
    } as unknown as AgentsClient;
    const store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main", client }] });
    store.start();
    await vi.waitFor(() => expect(onFrame).toBeTypeOf("function"));
    expect(store.getSnapshot()[0]!.cursor).toBe(1_200);

    // The gateway's log was reset: the new snapshot is at 20.
    snapshotSeq = 20;
    onFrame({ type: "resync_required", seq: 20 } as AgentsServerFrame);
    await vi.waitFor(() => expect(store.getSnapshot()[0]!.cursor).toBe(20));
    await vi.waitFor(() => expect(sent).toContainEqual({ type: "resume", cursor: 20 }));

    onFrame({ type: "event", seq: 21, event: { type: "inbox.item.upserted", subjectKind: "inbox_item", subjectId: "a", revision: 1, at: "2026-12-08T10:00:00.000Z", payload: { item: item("a", 21) } } } as unknown as AgentsServerFrame);
    expect(Object.keys(store.getSnapshot()[0]!.items)).toEqual(["a"]);
    store.stop();
  });
});
