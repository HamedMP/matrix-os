import { expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { fakeSocket } from "./support";

it("discards callbacks queued by a closed slot socket after a new subscription opens", async () => {
  const prior = fakeSocket();
  const next = fakeSocket();
  const createSocket = vi.fn().mockReturnValueOnce(prior).mockReturnValueOnce(next);
  const socketUrl = vi.fn((path: string) => new URL(path, "wss://build.example").href);
  const client = createAgentsClient({ request: vi.fn(), socketUrl, createSocket });
  const onFrame = vi.fn();
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const old = client.stream.open({ cursor: 9, onFrame, onOpen, onClose });
  await vi.waitFor(() => expect(createSocket).toHaveBeenCalledTimes(1));
  old.close();
  const current = client.stream.open({ cursor: 14, onFrame, onOpen, onClose });
  try {
    await vi.waitFor(() => expect(createSocket).toHaveBeenCalledTimes(2));
    expect(socketUrl.mock.calls.map(([path]) => path)).toEqual(["/ws/agents/stream?after=9", "/ws/agents/stream?after=14"]);
    prior.emit("open");
    prior.emit("message", { data: JSON.stringify({ type: "ready", seq: 9 }) });
    prior.emit("close");
    next.emit("open");
    next.emit("message", { data: JSON.stringify({ type: "ready", seq: 14 }) });
    expect(onFrame.mock.calls).toEqual([[{ type: "ready", seq: 14 }]]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  } finally { current.close(); }
});

it("measures a computer's offline deadline from its first disconnect until a ready frame", async () => {
  const { createAgentsInboxStore, OFFLINE_AFTER_MS } = await import("../../../packages/ui/src/agents/inbox-store");
  vi.useFakeTimers();
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const client = createAgentsClient({
    request: async path => path.includes("/inbox") ? Response.json({ items: [], nextCursor: null,
      counts: { needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 0 } }) : Response.json({ nodes: [] }),
    socketUrl: () => "ws://localhost/ws/agents/stream",
    createSocket: () => {
      const sock = fakeSocket();
      sockets.push(sock);
      if (sockets.length > 1) setTimeout(() => sock.emit("close"), 1);
      return sock;
    },
  });
  const store = createAgentsInboxStore({ computers: [{ computerId: "build", name: "Build", client }] });
  try {
    store.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.emit("message", { data: JSON.stringify({ type: "ready", seq: 0 }) });
    vi.setSystemTime(Date.now() + 60_000);
    const lastHeartbeat = Date.now();
    sockets[0]!.emit("message", { data: JSON.stringify({ type: "heartbeat", seq: 0, at: new Date().toISOString() }) });
    sockets[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(OFFLINE_AFTER_MS);
    expect(sockets.length).toBeGreaterThan(2);
    expect(store.getSnapshot()[0]).toMatchObject({ connection: "offline", answeredAt: lastHeartbeat });
  } finally { store.stop(); vi.useRealTimers(); }
});
