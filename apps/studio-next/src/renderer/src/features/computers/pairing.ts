import type { EnrollmentDecision, PendingEnrollment, Readiness } from "./api";

/**
 * The 87.1 -> 87.2 pairing flow as a pure reducer. The page issues an owner-bound code, polls the
 * platform until the computer starts enrolling with it, shows who is asking, and after Approve polls
 * the five readiness checks until they pass.
 */
export type PairingState =
  | { phase: "idle" }
  | { phase: "waiting"; userCode: string; expiresAt: string | null }
  | { phase: "pending"; enrollment: PendingEnrollment }
  | { phase: "deciding"; enrollment: PendingEnrollment; decision: "approve" | "deny" }
  | { phase: "approved"; enrollment: PendingEnrollment; nodeId: string | null; readiness: Readiness | null }
  | { phase: "denied"; enrollment: PendingEnrollment }
  | { phase: "expired"; userCode: string }
  | { phase: "error"; userCode: string | null; message: string };

export type PairingEvent =
  | { type: "code"; userCode: string; expiresAt: string | null }
  | { type: "found"; enrollment: PendingEnrollment }
  | { type: "not-found" }
  | { type: "decide"; decision: "approve" | "deny" }
  | { type: "decided"; result: EnrollmentDecision }
  | { type: "readiness"; readiness: Readiness }
  | { type: "failed"; message: string }
  | { type: "tick"; now: number }
  | { type: "reset" };

const codeOf = (state: PairingState): string | null =>
  state.phase === "waiting" || state.phase === "expired" ? state.userCode
    : state.phase === "error" ? state.userCode
      : state.phase === "idle" ? null : state.enrollment.userCode;

export function pairingReducer(state: PairingState, event: PairingEvent): PairingState {
  switch (event.type) {
    case "reset":
      return { phase: "idle" };
    case "code":
      // A new code only replaces a flow that has not reached a person's decision yet.
      if (state.phase === "pending" || state.phase === "deciding" || state.phase === "approved") return state;
      return { phase: "waiting", userCode: event.userCode, expiresAt: event.expiresAt };
    case "found":
      if (state.phase === "waiting" || state.phase === "pending" || state.phase === "error") {
        if (event.enrollment.status !== "pending") return state;
        return { phase: "pending", enrollment: event.enrollment };
      }
      return state;
    case "not-found":
      // A code that vanished while someone was looking at it expired or was used elsewhere.
      if (state.phase === "pending") return { phase: "expired", userCode: state.enrollment.userCode };
      return state;
    case "decide":
      return state.phase === "pending" ? { phase: "deciding", enrollment: state.enrollment, decision: event.decision } : state;
    case "decided":
      if (state.phase !== "deciding") return state;
      if (event.result.status === "denied") return { phase: "denied", enrollment: state.enrollment };
      return { phase: "approved", enrollment: state.enrollment, nodeId: event.result.nodeId, readiness: null };
    case "readiness":
      return state.phase === "approved" ? { ...state, readiness: event.readiness } : state;
    case "failed":
      if (state.phase === "deciding") return { phase: "pending", enrollment: state.enrollment };
      return { phase: "error", userCode: codeOf(state), message: event.message };
    case "tick":
      if (state.phase === "waiting" && state.expiresAt && Date.parse(state.expiresAt) <= event.now) return { phase: "expired", userCode: state.userCode };
      if (state.phase === "pending" && Date.parse(state.enrollment.expiresAt) <= event.now) return { phase: "expired", userCode: state.enrollment.userCode };
      return state;
  }
}

/** "13:42" until the code expires; "0:00" after. */
export function countdown(expiresAt: string | null, now: number): string {
  if (!expiresAt) return "";
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** What the page should poll right now. */
export function pollTarget(state: PairingState): { kind: "lookup"; userCode: string } | { kind: "readiness"; nodeId: string } | null {
  if (state.phase === "waiting") return { kind: "lookup", userCode: state.userCode };
  if (state.phase === "pending") return { kind: "lookup", userCode: state.enrollment.userCode };
  if (state.phase === "approved" && state.nodeId && !(state.readiness?.checks.every((check) => check.state === "ok"))) return { kind: "readiness", nodeId: state.nodeId };
  return null;
}

/** Normalises what a person types: "k7m4p9q2", "K7M4 P9Q2" -> "K7M4-P9Q2". */
export function normaliseCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}
