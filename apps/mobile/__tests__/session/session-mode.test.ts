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

  it("never sends input unless the last attach granted the writer lease (property)", () => {
    const event = fc.constantFrom<SessionEvent>(
      { type: "attached", ownership: "writer" }, { type: "attached", ownership: "observer" }, { type: "take-control" },
      { type: "release-control" }, { type: "lease-revoked" }, { type: "socket-closed" }, { type: "socket-failed" },
      { type: "exit", exitCode: 0 }, { type: "retry" },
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
