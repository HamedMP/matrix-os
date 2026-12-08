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
