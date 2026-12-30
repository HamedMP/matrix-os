// Terminal engine status (spec 2772 A1, E2, M5). WS-1 owns this file.
import { z } from "zod/v4";

/** The engines a terminal workspace can run on. `zellij` stays until PR Z. */
export const TerminalEngineSchema = z.enum(["herdr", "zellij"]);
export type TerminalEngine = z.infer<typeof TerminalEngineSchema>;

/** Why herdr-core is not ready. Fixed codes only: never a path or an `hc` message. */
export const HerdrCoreUnavailableReasonSchema = z.enum([
  "not_installed",
  "not_running",
  "incompatible",
  "timeout",
  "unavailable",
]);
export type HerdrCoreUnavailableReason = z.infer<typeof HerdrCoreUnavailableReasonSchema>;

const HerdrVersionSchema = z.string().regex(/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/);

export const HerdrCoreStatusSchema = z.discriminatedUnion("ready", [
  z.object({
    ready: z.literal(true),
    version: HerdrVersionSchema,
    /** Who started the core: Matrix's own unit, or the owner (self-host, E6). */
    managed: z.boolean(),
    /**
     * Saved tabs the runtime found with no terminal and no exit record since it
     * started: holders a restarted core did not adopt. Absent when there are none.
     */
    lostTerminals: z.number().int().min(1).max(1_000_000).optional(),
  }).strict(),
  z.object({
    ready: z.literal(false),
    reason: HerdrCoreUnavailableReasonSchema,
  }).strict(),
]);
export type HerdrCoreStatus = z.infer<typeof HerdrCoreStatusSchema>;

/** `GET /api/terminal/engine` and the runtime's `EngineStatus` socket op. */
export const TerminalEngineStatusSchema = z.object({
  /** The engine new workspaces take (host `MATRIX_TERMINAL_ENGINE`). */
  engine: TerminalEngineSchema,
  herdr: HerdrCoreStatusSchema,
  /** When the runtime last probed the core (ISO 8601); staleness is the reader's call. */
  observedAt: z.string().datetime(),
}).strict();
export type TerminalEngineStatus = z.infer<typeof TerminalEngineStatusSchema>;

/** Generic client error codes for the engine routes (spec "Errors"). */
export const TerminalEngineErrorCodeSchema = z.enum([
  "forbidden",
  "runtime_unavailable",
  "unavailable",
]);
export type TerminalEngineErrorCode = z.infer<typeof TerminalEngineErrorCodeSchema>;
