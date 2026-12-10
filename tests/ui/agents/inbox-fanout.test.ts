import { expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

it("shares eight read slots across authorized computer snapshots and project lookups", async () => {
  let active = 0;
  let peak = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const counts = { needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 0 };
  const computers = Array.from({ length: 10 }, (_, index) => {
    const computerId = String(index);
    return { computerId, name: computerId, client: createAgentsClient({
      request: async path => {
        calls.push(computerId + " " + path);
        active++;
        peak = Math.max(peak, active);
        try {
          await gate;
          if (path === "/api/terminal/workspaces") return Response.json({ workspaces: [] });
          if (path === "/api/agents/nodes") return Response.json({ nodes: [] });
          return Response.json({ items: [], nextCursor: null, counts });
        } finally { active--; }
      },
      socketUrl: () => "ws://localhost/ws/agents/stream",
      createSocket: () => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }),
    }) };
  });
  const store = createAgentsInboxStore({ computers });
  const signal = new AbortController().signal;
  try {
    store.start();
    await vi.waitFor(() => expect(active).toBeGreaterThan(0));
    expect(peak).toBeLessThanOrEqual(8);
    const projects = store.workspaceProjects("9", signal);
    release();
    await projects;
    await vi.waitFor(() => expect(store.getSnapshot().every(host => host.nodesStatus === "ready")).toBe(true));
    expect(peak).toBe(8);
    expect(calls.filter(path => path.endsWith("/api/terminal/workspaces"))).toEqual(["9 /api/terminal/workspaces"]);
  } finally { release(); store.stop(); }
});

it("a superseded first load cannot open a second subscription on the same slot", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  let firstList = true;
  const counts = { needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 4 };
  const createSocket = vi.fn(() => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }));
  const client = createAgentsClient({
    request: async path => {
      if (path === "/api/agents/nodes") return Response.json({ nodes: [] });
      if (firstList) { firstList = false; await first; }
      return Response.json({ items: [], nextCursor: null, counts });
    },
    socketUrl: path => "ws://localhost" + path, createSocket,
  });
  const store = createAgentsInboxStore({ computers: [{ computerId: "B", name: "Build server", client }] });
  try {
    store.start();
    store.retry("B");
    await vi.advanceTimersByTimeAsync(0);
    expect(createSocket).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(createSocket).toHaveBeenCalledTimes(1);
  } finally { release(); store.stop(); vi.useRealTimers(); }
});
