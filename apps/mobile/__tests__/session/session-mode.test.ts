import fc from "fast-check";

import { INITIAL_SESSION_MODE, inputRoute, leaseTakenOver, reduceSessionMode, type SessionEvent, type SessionMode } from "../../lib/session/session-mode";

const run = (events: SessionEvent[], from: SessionMode = INITIAL_SESSION_MODE) => events.reduce(reduceSessionMode, from);

describe("session mode (MB-V1, MB-V7)", () => {
  it("opens as an observer with typing off", () => {
    const mode = run([{ type: "attached", ownership: "observer" }]);
    expect(mode.phase).toBe("observing");
    expect(inputRoute(mode)).toBe("blocked");
    expect(mode.leaseRevoked).toBe(false);
  });

  it("Take control gets the writer lease and typing goes through", () => {
    const mode = run([{ type: "attached", ownership: "observer" }, { type: "take-control" }, { type: "attached", ownership: "writer" }]);
    expect(mode.phase).toBe("controlling");
    expect(inputRoute(mode)).toBe("send");
  });

  it("lease-revoked falls back to observing with Resume here", () => {
    const mode = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "lease-revoked" }]);
    expect(mode).toMatchObject({ phase: "observing", leaseRevoked: true, wantsControl: false });
    expect(inputRoute(mode)).toBe("blocked");
  });

  it("holds keys while a controlling session reconnects, and blocks them for an observer", () => {
    const controlling = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }]);
    expect(controlling.phase).toBe("reconnecting");
    expect(inputRoute(controlling)).toBe("hold");
    const observing = run([{ type: "attached", ownership: "observer" }, { type: "socket-closed" }]);
    expect(inputRoute(observing)).toBe("blocked");
  });

  it("an ended session stays ended until Retry, with its exit code", () => {
    const ended = run([{ type: "attached", ownership: "writer" }, { type: "exit", exitCode: 2 }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }]);
    expect(ended).toMatchObject({ phase: "ended", exitCode: 2 });
    expect(run([{ type: "retry" }], ended).phase).toBe("attaching");
  });

  it("an outage past the window stops asking for the writer lease and stops holding keys (Codex P0-3)", () => {
    const dropped = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }]);
    const lapsed = run([{ type: "control-lapsed" }], dropped);
    expect(lapsed).toMatchObject({ phase: "reconnecting", wantsControl: false, resumeTo: "observing", leaseRevoked: false });
    expect(inputRoute(lapsed)).toBe("blocked");
    // It comes back watching, and control returns only when the user asks for it.
    const back = run([{ type: "attached", ownership: "observer" }], lapsed);
    expect(back).toMatchObject({ phase: "observing", wantsControl: false, leaseRevoked: false });
    expect(run([{ type: "take-control" }], back).wantsControl).toBe(true);
  });

  it("the window lapsing changes nothing unless a controlling session is still reconnecting (Codex P0-3)", () => {
    const controlling = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }]);
    expect(run([{ type: "control-lapsed" }], controlling)).toBe(controlling);
    const asking = run([{ type: "attached", ownership: "observer" }, { type: "take-control" }]);
    expect(run([{ type: "control-lapsed" }], asking)).toBe(asking);
    const observing = run([{ type: "attached", ownership: "observer" }, { type: "socket-closed" }]);
    expect(run([{ type: "control-lapsed" }], observing)).toBe(observing);
    // A reconnect that failed outright must not take the lease back on its own either.
    const failed = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }, { type: "socket-failed" }]);
    expect(run([{ type: "control-lapsed" }], failed)).toMatchObject({ phase: "failed", wantsControl: false, resumeTo: "observing" });
  });

  it("reads another device's claim from the lease epoch a reconnect comes back with (Codex P0-3)", () => {
    // Every claim adds one, so this device's own reconnect is exactly one past the lease it held.
    expect(leaseTakenOver(3, 4)).toBe(false);
    // The computer forgot the terminal's lease count (nobody was attached) and this claim is the first since.
    expect(leaseTakenOver(3, 1)).toBe(false);
    // Someone else claimed in between.
    expect(leaseTakenOver(3, 5)).toBe(true);
    expect(leaseTakenOver(3, 2)).toBe(true);
    expect(leaseTakenOver(3, 3)).toBe(true);
    // It held a numbered lease and came back writing without one: not the lease it had.
    expect(leaseTakenOver(3, null)).toBe(true);
    // A computer that reports no lease numbers gives nothing to compare.
    expect(leaseTakenOver(null, null)).toBe(false);
    expect(leaseTakenOver(null, 7)).toBe(false);
  });

  it("never sends input unless the last attach granted the writer lease (property)", () => {
    const event = fc.constantFrom<SessionEvent>(
      { type: "attached", ownership: "writer" }, { type: "attached", ownership: "observer" }, { type: "take-control" },
      { type: "release-control" }, { type: "lease-revoked" }, { type: "socket-closed" }, { type: "socket-failed" },
      { type: "exit", exitCode: 0 }, { type: "retry" }, { type: "control-lapsed" },
    );
    fc.assert(fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      let mode = INITIAL_SESSION_MODE;
      let lastAttachWasWriter = false;
      for (const e of events) {
        mode = reduceSessionMode(mode, e);
        if (e.type === "attached" && mode.phase !== "ended") lastAttachWasWriter = e.ownership === "writer";
        if (e.type === "lease-revoked" || e.type === "retry" || e.type === "release-control") lastAttachWasWriter = false;
        if (inputRoute(mode) === "send" && !lastAttachWasWriter) return false;
      }
      return true;
    }));
  });
});
