import { describe, expect, it, vi } from "vitest";
import { createCollaborationDirectClient } from "../../packages/ui/src/collaboration/direct-client";
import { CLIENT_ORIGIN, PLATFORM, fakeDirectWorld, scopeId } from "../helpers/collaboration-direct-world";

/**
 * A refresh replaces the transcript, so output that arrives while the refresh handler is
 * still settling must wait for it. Delivering it immediately appends the daemon's replayed
 * snapshot to the transcript the refresh is about to clear, which is the duplicated-history
 * failure this ordering exists to prevent.
 */
describe("shared terminal refresh ordering", () => {
  it("delivers output queued behind a refresh only after the refresh settles", async () => {
    const world = fakeDirectWorld();
    const direct = createCollaborationDirectClient({
      platformBaseUrl: PLATFORM,
      fetchImpl: world.fetchImpl,
      webSocketFactory: world.webSocketFactory,
      clientOrigin: CLIENT_ORIGIN,
      now: world.now,
    });
    const order: string[] = [];
    let releaseRefresh: (() => void) | undefined;

    const stop = direct.subscribeTerminal(scopeId, {
      onReady: vi.fn(),
      onState: vi.fn(),
      onUnavailable: vi.fn(),
      onDisconnected: vi.fn(),
      onOutput: (frame) => { order.push(`output:${frame.sequence}`); },
      onRefreshRequired: () => new Promise<void>((resolve) => {
        order.push("refresh:start");
        releaseRefresh = () => { order.push("refresh:end"); resolve(); };
      }),
    });

    try {
      await vi.waitFor(() => expect(world.sockets).toHaveLength(1));
      const socket = world.sockets[0]!;
      socket.onopen?.();
      await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.stringContaining('"type":"handshake"')));
      const base = { version: 1, scopeId, resourceId: "terminal-1", authorityGeneration: "1", incarnation: `terminal-${"a".repeat(32)}` };
      socket.onmessage?.({ data: JSON.stringify({ ...base, type: "terminal.refresh_required", sequence: "5" }) });
      socket.onmessage?.({ data: JSON.stringify({ ...base, type: "terminal.output", sequence: "6", data: "aGk=" }) });

      // The refresh has not resolved, so the snapshot output must not have been delivered yet.
      await Promise.resolve();
      expect(order).toEqual(["refresh:start"]);

      releaseRefresh?.();
      await vi.waitFor(() => { expect(order).toContain("output:6"); });
      expect(order).toEqual(["refresh:start", "refresh:end", "output:6"]);
    } finally {
      stop();
      direct.close(scopeId);
    }
  });
});
