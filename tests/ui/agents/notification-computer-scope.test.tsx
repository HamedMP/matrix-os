// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useAgentToasts } from "../../../packages/ui/src/agents/agent-toasts";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

afterEach(cleanup);

const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";

function computer(computerId: string, ids: string[]) {
  const client = createAgentsClient({
    request: async path => {
      if (!path.startsWith("/api/agents/inbox")) return Response.json({ nodes: [] });
      const items = ids.map(id => ({
        id, computerId, source: "watchdog", sourceRef: id, kind: "stalled", state: "open", revision: 1,
        title: computerId, preview: null, harness: null, target: { kind: "terminal", workspaceId: "w", tabId: "t" },
        actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, seq: 1,
        createdAt: "2026-12-08T10:00:00Z", updatedAt: "2026-12-08T10:00:00Z",
      }));
      return Response.json({ items, nextCursor: null, counts: { needsYou: ids.length, open: ids.length,
        byFilter: { all: ids.length, agents: ids.length, rabbits: 0, computers: 0 }, seq: 1 } });
    },
    socketUrl: () => "ws://localhost/ws/agents/stream",
    createSocket: () => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }),
  });
  return { name: computerId, computerId, client };
}

it("keeps notifications independent when two computers report the same item IDs", async () => {
  const mainIds = [first];
  const buildIds: string[] = [];
  const store = createAgentsInboxStore({ computers: [computer("main", mainIds), computer("build", buildIds)] });
  const { result } = renderHook(() => useAgentToasts(store));
  try {
    act(() => store.start());
    await waitFor(() => expect(store.getSnapshot().map(c => c.status)).toEqual(["ready", "ready"]));
    expect(result.current.toasts).toHaveLength(0);
    mainIds.push(second);
    buildIds.push(first, second);
    act(() => store.retry());
    await waitFor(() => expect(result.current.toasts).toHaveLength(3));
    const build = result.current.toasts.find(row => row.computerId === "build" && row.item.id === second)!;
    act(() => result.current.dismiss(build));
    expect(result.current.toasts.map(row => [row.computerId, row.item.id])).toEqual(expect.arrayContaining([
      ["main", second], ["build", first],
    ]));
    expect(result.current.toasts).toHaveLength(2);
  } finally { store.stop(); }
});
