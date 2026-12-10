import { TerminalTabServerFrameSchema } from "@matrix-os/contracts";
import { terminalRefKey } from "./terminal-session-id";

interface TerminalMessageIdentity {
  sessionId: string;
  revision: number;
}

export type TerminalServerMessage =
  | (TerminalMessageIdentity & {
      type: "attached";
      state: "running";
      exitCode: null;
      fromSeq: number;
      canonicalSize: TerminalCanonicalSize;
      capabilities: string[];
      ownership: "writer" | "observer";
      leaseEpoch: number | null;
      /** credit-v1 offer (spec 2772 P7), when the gateway enforces credit. */
      credit: import("@matrix-os/contracts").TerminalCreditOffer | null;
    })
  | (TerminalMessageIdentity & { type: "resync"; generation: number; reason: "behind" | "history-unavailable" })
  | (TerminalMessageIdentity & { type: "scroll-state"; state: import("@matrix-os/contracts").TerminalScrollState | null })
  | (TerminalMessageIdentity & { type: "canonical-size"; cols: number; rows: number })
  | (TerminalMessageIdentity & { type: "output"; data: string; seq: number; end: number | null })
  | (TerminalMessageIdentity & {
      type: "snapshot";
      data: string;
      seq: number;
      presentationRevision: number;
      canonicalSize: TerminalCanonicalSize;
    })
  | (TerminalMessageIdentity & { type: "replay-start" })
  | (TerminalMessageIdentity & { type: "replay-end" })
  | (TerminalMessageIdentity & { type: "pong" })
  | (TerminalMessageIdentity & { type: "exit"; code: number | null })
  | { type: "lease-revoked"; sessionId: string; epoch: number | null }
  | { type: "error"; message: string; code?: string; sessionId?: string };

export interface TerminalCanonicalSize {
  cols: number;
  rows: number;
}

export function stripTerminalControls(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

export function parseTerminalServerMessage(raw: string): TerminalServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (_err: unknown) {
    return null;
  }

  const validated = TerminalTabServerFrameSchema.safeParse(parsed);
  if (!validated.success) return null;
  const msg = validated.data;

  if (msg.type === "error" || msg.type === "safe-error") {
    return {
      type: "error",
      message: msg.type === "error" ? msg.message : msg.error.safeMessage,
      ...(msg.type === "error" ? { code: msg.code } : {}),
      ...(msg.terminalRef ? { sessionId: terminalRefKey(msg.terminalRef) } : {}),
    };
  }
  if (msg.type === "lease-revoked") {
    return {
      type: "lease-revoked",
      sessionId: terminalRefKey(msg.terminalRef),
      epoch: msg.epoch,
    };
  }

  const identity: TerminalMessageIdentity = {
    sessionId: terminalRefKey(msg.terminalRef),
    revision: msg.revision,
  };
  switch (msg.type) {
    case "attached":
      return {
        ...identity,
        type: "attached",
        state: "running",
        exitCode: null,
        fromSeq: msg.nextSeq,
        canonicalSize: msg.canonicalSize,
        capabilities: msg.capabilities ?? [],
        ownership: msg.ownership ?? "writer",
        leaseEpoch: msg.leaseEpoch ?? null,
        credit: msg.capabilities?.includes("credit-v1") && msg.credit ? msg.credit : null,
      };
    case "resync":
      return { ...identity, type: "resync", generation: msg.generation, reason: msg.reason };
    case "scroll-state":
      return { ...identity, type: "scroll-state", state: msg.state };
    case "canonical-size":
      return { ...identity, type: "canonical-size", ...msg.canonicalSize };
    case "output":
      return { ...identity, type: "output", data: msg.data, seq: msg.seq, end: msg.end ?? null };
    case "snapshot":
      return {
        ...identity,
        type: "snapshot",
        data: msg.ansi,
        seq: msg.seq,
        presentationRevision: msg.presentationRevision ?? 0,
        canonicalSize: msg.canonicalSize,
      };
    case "replay-start":
    case "replay-evicted":
    case "replay-gap":
      return { ...identity, type: "replay-start" };
    case "replay-end":
      return { ...identity, type: "replay-end" };
    case "pong":
      return { ...identity, type: "pong" };
    case "exit":
      return { ...identity, type: "exit", code: msg.exitCode };
  }
}
