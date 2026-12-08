// Outcome: a network blip never flashes red; an offline computer keeps retrying politely and stops
// after 5 tries until the user comes back. Faults detected: "reconnecting" before 800 ms, "offline"
// before 5 s, retries outside the 1/2/4/8/16 s backoff, more than 5 automatic retries, a success that
// does not return to connected.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  connectionStep, connectionView, INITIAL_CONNECTION, MAX_AUTO_RETRIES, nextWakeAt, OFFLINE_AFTER_MS, RECONNECTING_AFTER_MS,
  retryDue, type ConnectionEvent, type ConnectionMachine,
} from "@matrix-os/ui/studio";

const lostAt0 = connectionStep(connectionStep(INITIAL_CONNECTION, { type: "ok", at: 0 }), { type: "lost", at: 1_000 });

describe("connection machine", () => {
  it("no change at 799 ms, reconnecting at 800 ms, offline at 5 s", () => {
    expect(connectionView(lostAt0, 1_799).connection).toBe("connected");
    expect(connectionView(lostAt0, 1_800).connection).toBe("reconnecting");
    expect(connectionView(lostAt0, 5_999).connection).toBe("reconnecting");
    expect(connectionView(lostAt0, 6_000).connection).toBe("offline");
  });

  it("retries at 1, 2, 4, 8, 16 s, then stops until focus or Reconnect", () => {
    let state = lostAt0;
    let t = 6_000;
    const gaps: number[] = [];
    while (state.nextRetryAt !== null) {
      const due = state.nextRetryAt;
      expect(retryDue(state, due - 1)).toBe(false);
      expect(retryDue(state, due)).toBe(true);
      gaps.push(due - t);
      t = due;
      state = connectionStep(state, { type: "retry-failed", at: t });
    }
    expect(gaps).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
    expect(connectionView(state, t + 60_000)).toMatchObject({ connection: "offline", stopped: true });
    state = connectionStep(state, { type: "resume", at: t + 60_000 });
    expect(retryDue(state, t + 60_000)).toBe(true);
    expect(state.attempts).toBe(0);
  });

  it("shows retry N of 5 while retrying", () => {
    const state = connectionStep(lostAt0, { type: "retry-failed", at: 7_000 });
    expect(connectionView(state, 7_001)).toMatchObject({ connection: "offline", retry: { attempt: 1, of: 5 }, stopped: false });
  });

  it("schedules one wake-up at each boundary", () => {
    expect(nextWakeAt(lostAt0, 1_000)).toBe(1_800);
    expect(nextWakeAt(lostAt0, 1_800)).toBe(6_000);
    expect(nextWakeAt(lostAt0, 6_000)).toBe(7_000);
    expect(nextWakeAt(INITIAL_CONNECTION, 0)).toBeNull();
  });

  it("property: invariants hold for any event sequence", () => {
    const event = fc.tuple(fc.constantFrom<ConnectionEvent["type"]>("ok", "lost", "retry-failed", "resume"), fc.integer({ min: 0, max: 20_000 }));
    fc.assert(fc.property(fc.array(event, { maxLength: 60 }), (events) => {
      let state: ConnectionMachine = INITIAL_CONNECTION;
      let t = 0;
      let autoRetriesSinceResume = 0;
      for (const [type, dt] of events) {
        t += dt;
        const before = state;
        state = connectionStep(state, { type, at: t } as ConnectionEvent);
        if (type === "ok") expect(connectionView(state, t).connection).toBe("connected");
        if (type === "retry-failed" && before.lostAt !== null) autoRetriesSinceResume += 1;
        if (type === "resume" || type === "ok" || (type === "lost" && before.lostAt === null)) autoRetriesSinceResume = 0;
        expect(state.attempts).toBeLessThanOrEqual(MAX_AUTO_RETRIES);
        expect(state.attempts).toBe(Math.min(MAX_AUTO_RETRIES, autoRetriesSinceResume));
        if (state.lostAt !== null) {
          expect(connectionView(state, state.lostAt + RECONNECTING_AFTER_MS - 1).connection).toBe("connected");
          expect(connectionView(state, state.lostAt + OFFLINE_AFTER_MS - 1).connection).not.toBe("offline");
        }
      }
    }), { numRuns: 300 });
  });
});
