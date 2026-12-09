import { describe, expect, it } from "vitest";
import { FIXTURE_ENROLLMENT, FIXTURE_READINESS } from "./fixtures";
import { countdown, normaliseCode, pairingReducer, pollTarget, type PairingState } from "./pairing";

const enrollment = { ...FIXTURE_ENROLLMENT, expiresAt: "2026-12-09T12:15:00Z" };
const NOW = Date.parse("2026-12-09T12:00:00Z");

describe("pairing flow (87.1 -> 87.2)", () => {
  it("waits on the issued code, then shows the computer that started enrolling with it", () => {
    let state: PairingState = pairingReducer({ phase: "idle" }, { type: "code", userCode: "K7M4-P9Q2", expiresAt: enrollment.expiresAt });
    expect(pollTarget(state)).toEqual({ kind: "lookup", userCode: "K7M4-P9Q2" });
    state = pairingReducer(state, { type: "not-found" });
    expect(state.phase).toBe("waiting");
    state = pairingReducer(state, { type: "found", enrollment });
    expect(state.phase).toBe("pending");
  });

  it("approves, then polls readiness until every check passes", () => {
    let state: PairingState = { phase: "pending", enrollment };
    state = pairingReducer(state, { type: "decide", decision: "approve" });
    expect(pollTarget(state)).toBeNull();
    state = pairingReducer(state, { type: "decided", result: { status: "approved", nodeId: "n1" } });
    expect(pollTarget(state)).toEqual({ kind: "readiness", nodeId: "n1" });
    state = pairingReducer(state, { type: "readiness", readiness: FIXTURE_READINESS });
    expect(pollTarget(state)).toEqual({ kind: "readiness", nodeId: "n1" });
    const done = { ...FIXTURE_READINESS, checks: FIXTURE_READINESS.checks.map((check) => ({ ...check, state: "ok" as const })) };
    state = pairingReducer(state, { type: "readiness", readiness: done });
    expect(pollTarget(state)).toBeNull();
  });

  it("keeps the request on screen when a decision fails, and reads a vanished code as expired", () => {
    const deciding = pairingReducer({ phase: "pending", enrollment }, { type: "decide", decision: "deny" });
    expect(pairingReducer(deciding, { type: "failed", message: "x" })).toEqual({ phase: "pending", enrollment });
    expect(pairingReducer({ phase: "pending", enrollment }, { type: "not-found" })).toEqual({ phase: "expired", userCode: "K7M4-P9Q2" });
  });

  it("never lets a re-issued code replace a request a person is looking at", () => {
    const pending: PairingState = { phase: "pending", enrollment };
    expect(pairingReducer(pending, { type: "code", userCode: "AAAA-BBBB", expiresAt: null })).toBe(pending);
  });

  it("denies, and expires on the clock", () => {
    const denied = pairingReducer(pairingReducer({ phase: "pending", enrollment }, { type: "decide", decision: "deny" }), { type: "decided", result: { status: "denied", nodeId: null } });
    expect(denied.phase).toBe("denied");
    const waiting: PairingState = { phase: "waiting", userCode: "K7M4-P9Q2", expiresAt: "2026-12-09T11:59:00Z" };
    expect(pairingReducer(waiting, { type: "tick", now: NOW }).phase).toBe("expired");
  });

  it("formats the countdown and normalises typed codes", () => {
    expect(countdown("2026-12-09T12:13:42Z", NOW)).toBe("13:42");
    expect(countdown("2026-12-09T11:00:00Z", NOW)).toBe("0:00");
    expect(normaliseCode("k7m4 p9q2")).toBe("K7M4-P9Q2");
    expect(normaliseCode("k7m")).toBe("K7M");
  });
});
