/**
 * Session view mode (spec 2794 MB-V1, M3.1/M3.2/M3.11-M3.13). Opening a
 * session never steals it: it attaches as an observer with typing off.
 * "Take control" asks for the writer lease; `lease-revoked` drops back to
 * observing with "Resume here". A dropped socket is "reconnecting", never an
 * error, until the reconnect itself fails.
 *
 * A reconnect never asks for the writer lease by itself. The computer has no
 * way to say whether another device wrote while this one was away (its lease
 * number starts over when nobody is attached, so it cannot prove continuity),
 * and asking again would take the lease from that device. So every drop comes
 * back watching, and control returns only when the user asks.
 */
export type SessionPhase = "attaching" | "observing" | "controlling" | "reconnecting" | "ended" | "failed";

export interface SessionMode {
  phase: SessionPhase;
  /** The user asked to type here and the socket has not dropped since: the next attach asks for the writer lease. */
  wantsControl: boolean;
  /** Another device took the lease from this one. */
  leaseRevoked: boolean;
  /**
   * What this device was doing when the socket dropped. A reconnect always
   * returns watching; "controlling" only means keys typed in the first 5 s of
   * the outage are still collected, to be counted and reported, never sent.
   */
  resumeTo: "observing" | "controlling";
  exitCode: number | null;
}

export type SessionEvent =
  | { type: "attached"; ownership: "writer" | "observer" }
  | { type: "take-control" }
  | { type: "release-control" }
  | { type: "lease-revoked" }
  | { type: "socket-closed" }
  | { type: "socket-failed" }
  /** The outage outlasted the held-input window (5 s from the drop). */
  | { type: "control-lapsed" }
  | { type: "exit"; exitCode: number | null }
  | { type: "retry" };

export const INITIAL_SESSION_MODE: SessionMode = {
  phase: "attaching",
  wantsControl: false,
  leaseRevoked: false,
  resumeTo: "observing",
  exitCode: null,
};

export function reduceSessionMode(mode: SessionMode, event: SessionEvent): SessionMode {
  if (mode.phase === "ended" && event.type !== "retry") return mode;
  switch (event.type) {
    case "attached": {
      const writer = event.ownership === "writer";
      return {
        ...mode,
        phase: writer ? "controlling" : "observing",
        resumeTo: writer ? "controlling" : "observing",
        // Asked for control but got observer: someone else holds the lease.
        leaseRevoked: !writer && mode.wantsControl ? true : writer ? false : mode.leaseRevoked,
        wantsControl: writer,
      };
    }
    case "take-control":
      return { ...mode, wantsControl: true, leaseRevoked: false, phase: mode.phase === "observing" ? "attaching" : mode.phase };
    case "release-control":
      return { ...mode, wantsControl: false, phase: mode.phase === "controlling" ? "attaching" : mode.phase };
    case "lease-revoked":
      return { ...mode, phase: "observing", resumeTo: "observing", wantsControl: false, leaseRevoked: true };
    case "socket-closed":
      // Whatever it was doing, the reconnect watches: only "Take control" asks for the writer lease.
      return mode.phase === "failed"
        ? { ...mode, wantsControl: false, resumeTo: "observing" }
        : { ...mode, phase: "reconnecting", wantsControl: false };
    case "socket-failed":
      return { ...mode, phase: "failed" };
    case "control-lapsed":
      // Past the window, keys typed during the outage are no longer collected.
      return mode.resumeTo === "controlling" && (mode.phase === "reconnecting" || mode.phase === "failed")
        ? { ...mode, wantsControl: false, resumeTo: "observing" }
        : mode;
    case "exit":
      return { ...mode, phase: "ended", exitCode: event.exitCode, wantsControl: false };
    case "retry":
      return { ...INITIAL_SESSION_MODE, wantsControl: mode.wantsControl };
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** Whether keys typed now go to the computer, are collected to be reported as not sent, or are not accepted. */
export function inputRoute(mode: SessionMode): "send" | "hold" | "blocked" {
  if (mode.phase === "controlling") return "send";
  if (mode.phase === "reconnecting" && mode.resumeTo === "controlling") return "hold";
  return "blocked";
}
