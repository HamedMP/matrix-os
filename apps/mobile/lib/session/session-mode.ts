/**
 * Session view mode (spec 2794 MB-V1, M3.1/M3.2/M3.11-M3.13). Opening a
 * session never steals it: it attaches as an observer with typing off.
 * "Take control" asks for the writer lease; `lease-revoked` drops back to
 * observing with "Resume here". A dropped socket is "reconnecting", never an
 * error, until the reconnect itself fails.
 */
export type SessionPhase = "attaching" | "observing" | "controlling" | "reconnecting" | "ended" | "failed";

export interface SessionMode {
  phase: SessionPhase;
  /** The user asked to type here; reconnects ask for the writer lease again. */
  wantsControl: boolean;
  /** Another device took the lease from this one. */
  leaseRevoked: boolean;
  /** Where a reconnect returns to. */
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
      return mode.phase === "failed" ? mode : { ...mode, phase: "reconnecting" };
    case "socket-failed":
      return { ...mode, phase: "failed" };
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

/** Whether keys typed now go to the computer, wait for a reconnect, or are not accepted. */
export function inputRoute(mode: SessionMode): "send" | "hold" | "blocked" {
  if (mode.phase === "controlling") return "send";
  if (mode.phase === "reconnecting" && mode.resumeTo === "controlling") return "hold";
  return "blocked";
}
