import fc from "fast-check";

import { INITIAL_SESSION_MODE, inputRoute, reduceSessionMode, type SessionEvent, type SessionMode } from "../../lib/session/session-mode";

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

  it("a dropped socket stops asking for the writer lease at once: the reconnect watches (Codex run 2 P0-2)", () => {
    const dropped = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }]);
    expect(dropped).toMatchObject({ phase: "reconnecting", wantsControl: false, resumeTo: "controlling" });
    // Keys typed until it is back are still collected, so they can be counted and reported.
    expect(inputRoute(dropped)).toBe("hold");
    // It comes back watching, with no claim that another device took over, and control returns only when the user asks.
    const back = run([{ type: "attached", ownership: "observer" }], dropped);
    expect(back).toMatchObject({ phase: "observing", wantsControl: false, leaseRevoked: false, resumeTo: "observing" });
    expect(inputRoute(back)).toBe("blocked");
    expect(run([{ type: "take-control" }], back).wantsControl).toBe(true);
  });

  it("a drop cancels a Take control that had not attached yet, and one that had failed (Codex run 2 P0-2)", () => {
    const asking = run([{ type: "attached", ownership: "observer" }, { type: "take-control" }, { type: "socket-closed" }]);
    expect(asking).toMatchObject({ phase: "reconnecting", wantsControl: false });
    const failed = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-failed" }, { type: "socket-closed" }]);
    expect(failed).toMatchObject({ phase: "failed", wantsControl: false, resumeTo: "observing" });
    // Retry after that reattaches watching.
    expect(run([{ type: "retry" }], failed)).toMatchObject({ phase: "attaching", wantsControl: false });
  });

  it("an outage past the window stops holding keys (Codex P0-3)", () => {
    const dropped = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }]);
    const lapsed = run([{ type: "control-lapsed" }], dropped);
    expect(lapsed).toMatchObject({ phase: "reconnecting", wantsControl: false, resumeTo: "observing", leaseRevoked: false });
    expect(inputRoute(lapsed)).toBe("blocked");
  });

  it("the window lapsing changes nothing unless a controlling session is still reconnecting (Codex P0-3)", () => {
    const controlling = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }]);
    expect(run([{ type: "control-lapsed" }], controlling)).toBe(controlling);
    const asking = run([{ type: "attached", ownership: "observer" }, { type: "take-control" }]);
    expect(run([{ type: "control-lapsed" }], asking)).toBe(asking);
    const observing = run([{ type: "attached", ownership: "observer" }, { type: "socket-closed" }]);
    expect(run([{ type: "control-lapsed" }], observing)).toBe(observing);
    // A reconnect that failed outright stops holding keys too.
    const failed = run([{ type: "take-control" }, { type: "attached", ownership: "writer" }, { type: "socket-closed" }, { type: "socket-failed" }]);
    expect(run([{ type: "control-lapsed" }], failed)).toMatchObject({ phase: "failed", wantsControl: false, resumeTo: "observing" });
  });

  it("asks for the writer lease only on Take control, never after a drop (property, Codex run 2 P0-2)", () => {
    const event = fc.constantFrom<SessionEvent>(
      { type: "attached", ownership: "writer" }, { type: "attached", ownership: "observer" }, { type: "take-control" },
      { type: "release-control" }, { type: "lease-revoked" }, { type: "socket-closed" }, { type: "socket-failed" },
      { type: "exit", exitCode: 0 }, { type: "retry" }, { type: "control-lapsed" },
    );
    fc.assert(fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      let mode = INITIAL_SESSION_MODE;
      // Whether the user asked (or the computer granted the lease) since the socket last dropped.
      let askedSinceDrop = false;
      for (const e of events) {
        mode = reduceSessionMode(mode, e);
        if (e.type === "take-control" || (e.type === "attached" && e.ownership === "writer")) askedSinceDrop = true;
        if (e.type === "socket-closed") askedSinceDrop = false;
        if (mode.wantsControl && !askedSinceDrop) return false;
      }
      return true;
    }));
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
