import { z } from "zod/v4";

/** R.13 states plus idle and error (FR-17). */
export const RABBIT_STATES = ["hatching", "working", "needs_you", "paused", "offline", "idle", "error"] as const;
export const RabbitStateSchema = z.enum(RABBIT_STATES);
export type RabbitState = z.infer<typeof RabbitStateSchema>;

/** FR-17 precedence, highest first. */
export const RABBIT_STATE_PRECEDENCE: readonly RabbitState[] = ["hatching", "paused", "offline", "needs_you", "error", "working", "idle"];

export const RABBIT_STALE_AFTER_MS = 60_000;

export const RabbitStatusSchema = z.object({
  state: RabbitStateSchema,
  asOf: z.iso.datetime({ offset: true }),
  pausedUntil: z.iso.datetime({ offset: true }).optional(),
  /** Offline copy: the computer's label and how long it has been gone. */
  computerLabel: z.string().min(1).max(80).optional(),
  offlineSince: z.iso.datetime({ offset: true }).optional(),
  asleep: z.boolean().optional(),
}).strict();
export type RabbitStatus = z.infer<typeof RabbitStatusSchema>;

/** Home computer connection, from the WS-3 computers store (`unknown` when no heartbeat source exists). */
export type RabbitComputerConnection =
  | { state: "online" }
  | { state: "reconnecting" }
  | { state: "offline"; since: string; asleep?: boolean }
  | { state: "unknown" };

export interface RabbitStatusInput {
  now: Date;
  hatching: boolean;
  pausedUntil: string | null;
  computer: RabbitComputerConnection;
  computerLabel?: string;
  /** Any blocking needs condition (A5 fills it from `deriveRabbitNeeds`). */
  needsBlocking: boolean;
  /** Its most recent finished task failed and nothing newer is running. */
  lastTaskFailed: boolean;
  /** A task is queued or running. */
  working: boolean;
}

/** Pure FR-17 derivation. Every input maps to exactly one state by the precedence list. */
export function deriveRabbitStatus(input: RabbitStatusInput): RabbitStatus {
  const asOf = input.now.toISOString();
  const pausedUntil = input.pausedUntil && Date.parse(input.pausedUntil) > input.now.getTime() ? input.pausedUntil : null;
  const candidates: Record<RabbitState, boolean> = {
    hatching: input.hatching,
    paused: pausedUntil !== null,
    offline: input.computer.state === "offline",
    needs_you: input.needsBlocking,
    error: input.lastTaskFailed,
    working: input.working,
    idle: true,
  };
  const state = RABBIT_STATE_PRECEDENCE.find((candidate) => candidates[candidate])!;
  return {
    state,
    asOf,
    ...(state === "paused" && pausedUntil ? { pausedUntil: new Date(pausedUntil).toISOString() } : {}),
    ...(state === "offline" && input.computer.state === "offline" ? {
      offlineSince: new Date(input.computer.since).toISOString(),
      ...(input.computerLabel ? { computerLabel: input.computerLabel } : {}),
      ...(input.computer.asleep ? { asleep: true } : {}),
    } : {}),
  };
}

/** `Mascot/Rabbit avatar` status dot (5 statuses; "done" is a transient UI overlay). */
export type RabbitAvatarDot = "none" | "working" | "needs_you" | "offline" | "done";
export function rabbitAvatarDot(state: RabbitState): Exclude<RabbitAvatarDot, "done"> {
  switch (state) {
    case "idle":
    case "paused":
      return "none";
    case "hatching":
    case "working":
      return "working";
    case "needs_you":
    case "error":
      return "needs_you";
    case "offline":
      return "offline";
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

export function isRabbitStatusStale(asOf: string, now: Date): boolean {
  const at = Date.parse(asOf);
  return !Number.isFinite(at) || now.getTime() - at > RABBIT_STALE_AFTER_MS;
}
