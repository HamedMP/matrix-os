import { describe, expect, it, vi } from "vitest";
import type { ActivityInboxItem, AgentsServerFrame, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const counts = (seq: number): InboxCounts => ({ needsYou: 1, open: 1, byFilter: { all: 1, agents: 1, rabbits: 0, computers: 0 }, seq });
const item = (overrides: Partial<ActivityInboxItem> = {}): ActivityInboxItem => ({
  id: "a", source: "terminal", sourceRef: "w1:a", kind: "question", state: "open", revision: 1, title: "a", preview: null, harness: null,
  computerId: "main", target: { kind: "none" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
  seq: 1, createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
  ...overrides,
} as unknown as ActivityInboxItem);

function harness(act: () => Promise<ActivityInboxItem>) {
  let onFrame!: (frame: AgentsServerFrame) => void;
  const client = {
    inbox: { list: vi.fn(async () => ({ items: [item()], nextCursor: null, counts: counts(1) })), act: vi.fn(act) },
    nodes: { list: vi.fn(async () => []) },
    stream: { open: (input: { onFrame(frame: AgentsServerFrame): void; onOpen?(): void }) => { onFrame = input.onFrame; input.onOpen?.(); return { send: () => undefined, close: () => undefined }; } },
  } as unknown as AgentsClient;
  const store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main", client }] });
  return { store, frame: (f: AgentsServerFrame) => onFrame(f), ready: () => vi.waitFor(() => expect(onFrame).toBeTypeOf("function")) };
}

const resolved = (seq: number) => ({
  type: "event", seq,
  event: { type: "inbox.item.resolved", subjectKind: "inbox_item", subjectId: "a", revision: 2, at: "2026-12-08T10:01:00.000Z", payload: { item: item({ state: "dismissed", revision: 2, seq }) } },
}) as unknown as AgentsServerFrame;

// Fault detected (Codex round 3 P1-8): the stream confirmed the dismissal, the HTTP reply was lost,
// and the catch restored the old card over the committed state.
describe("inbox store: failed action after the stream confirmed it", () => {
  it("keeps the committed state instead of restoring the stale card", async () => {
    let fail!: (error: Error) => void;
    const h = harness(() => new Promise((_, reject) => { fail = reject; }));
    h.store.start();
    await h.ready();
    await vi.waitFor(() => expect(h.store.getSnapshot()[0]!.items.a).toBeDefined());
    const acting = h.store.act("main", item(), { type: "dismiss", baseRevision: 1 } as never);
    h.frame(resolved(2));
    fail(new Error("network"));
    await expect(acting).rejects.toThrow("network");
    expect(h.store.getSnapshot()[0]!.items.a).toBeUndefined();
    h.store.stop();
  });

  it("still restores the card when nothing newer arrived (the person sees it and why)", async () => {
    const h = harness(async () => { throw new Error("network"); });
    h.store.start();
    await h.ready();
    await vi.waitFor(() => expect(h.store.getSnapshot()[0]!.items.a).toBeDefined());
    await expect(h.store.act("main", item(), { type: "dismiss", baseRevision: 1 } as never)).rejects.toThrow("network");
    expect(h.store.getSnapshot()[0]!.items.a).toMatchObject({ state: "open", revision: 1 });
    h.store.stop();
  });

  // Fault detected (Codex round 4 P1-7): a reopen reply at revision 2 arrived after the stream had
  // dismissed the item at revision 3; the dismissal removed the row, so the reply reinserted it.
  it("ignores a successful reply older than what the stream already delivered", async () => {
    let succeed!: (value: ActivityInboxItem) => void;
    const h = harness(() => new Promise((resolve) => { succeed = resolve; }));
    h.store.start();
    await h.ready();
    await vi.waitFor(() => expect(h.store.getSnapshot()[0]!.items.a).toBeDefined());
    const acting = h.store.act("main", item(), { type: "snooze", baseRevision: 1 } as never);
    h.frame({
      type: "event", seq: 3,
      event: { type: "inbox.item.resolved", subjectKind: "inbox_item", subjectId: "a", revision: 3, at: "2026-12-08T10:02:00.000Z", payload: { item: item({ state: "dismissed", revision: 3, seq: 3 }) } },
    } as unknown as AgentsServerFrame);
    succeed(item({ state: "open", revision: 2 }));
    await acting;
    expect(h.store.getSnapshot()[0]!.items.a).toBeUndefined();
    h.store.stop();
  });
});
