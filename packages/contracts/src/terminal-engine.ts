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

export const TerminalMigrationReasonSchema = z.enum([
  "recent_input", "working", "waiting", "needs_you", "agent_unknown",
  "busy", "moves_in_one_hour", "unsupported_tab", "step_timeout", "input_fence", "migration_failed",
]);
export type TerminalMigrationReason = z.infer<typeof TerminalMigrationReasonSchema>;

const CountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const TerminalMigrationReportSchema = z.object({
  revision: CountSchema,
  moved: CountSchema,
  relaunched: CountSchema,
  waiting: CountSchema,
  failed: CountSchema,
  reasons: z.partialRecord(TerminalMigrationReasonSchema, CountSchema),
}).strict();
export type TerminalMigrationReport = z.infer<typeof TerminalMigrationReportSchema>;

export const TerminalMigrationEventSchema = z.object({
  type: z.literal("terminal.engine.migration"),
  report: TerminalMigrationReportSchema,
}).strict();
export type TerminalMigrationEvent = z.infer<typeof TerminalMigrationEventSchema>;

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
  migration: TerminalMigrationReportSchema.optional(),
}).strict();
export type TerminalEngineStatus = z.infer<typeof TerminalEngineStatusSchema>;

/** Generic client error codes for the engine routes (spec "Errors"). */
export const TerminalEngineErrorCodeSchema = z.enum([
  "forbidden",
  "runtime_unavailable",
  "unavailable",
]);
export type TerminalEngineErrorCode = z.infer<typeof TerminalEngineErrorCodeSchema>;

// ---------------------------------------------------------------------------
// Spawn primitives for other workstreams (spec 2772 X1–X3; WS-4 builds on them).
// ---------------------------------------------------------------------------

export const TerminalSpawnRefSchema = z.object({
  workspaceId: z.string().regex(/^tws_[a-f0-9]{32}$/),
  tabId: z.string().regex(/^tt_[a-f0-9]{32}$/),
}).strict();
export type TerminalSpawnRef = z.infer<typeof TerminalSpawnRefSchema>;

export const TERMINAL_SPAWN_MAX_LABELS = 16;
/** Same rules as the gateway's agent registry, so a label the contract accepts is never refused after a spawn. */
export const TerminalSpawnLabelKeySchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,62}$/);
export const TerminalSpawnLabelValueSchema = z.string().max(128).regex(/^[^\u0000-\u001f\u007f]*$/);
export const TerminalSpawnLabelsSchema = z.record(TerminalSpawnLabelKeySchema, TerminalSpawnLabelValueSchema)
  .refine((labels) => Object.keys(labels).length <= TERMINAL_SPAWN_MAX_LABELS, { message: "Too many labels" });

export const TerminalSpawnLifetimeSchema = z.enum(["outlives-parent", "dies-with-parent"]);
export const TerminalSpawnPlacementSchema = z.enum(["split-right", "split-below", "tab", "space"]);

/** `POST /api/terminal/spawn` (X1). Cross-computer spawns call the target computer's gateway. */
export const TerminalSpawnRequestSchema = z.object({
  name: z.string().min(1).max(80),
  cwd: z.string().max(4_096).default(""),
  argv: z.array(z.string().min(1).max(4_096)).min(1).max(64).optional(),
  template: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  task: z.string().min(1).max(16_000).optional(),
  parent: TerminalSpawnRefSchema.optional(),
  lifetime: TerminalSpawnLifetimeSchema.default("outlives-parent"),
  /** Spawns never take focus or selection unless asked (80.2). */
  focus: z.boolean().default(false),
  placement: TerminalSpawnPlacementSchema.optional(),
  labels: TerminalSpawnLabelsSchema.default({}),
  projectId: z.string().min(1).max(160).optional(),
}).strict();
export type TerminalSpawnRequest = z.infer<typeof TerminalSpawnRequestSchema>;

export const TerminalWaitUntilSchema = z.enum(["done", "blocked", "exit", "needs-you"]);
export const TERMINAL_WAIT_MAX_MS = 24 * 60 * 60 * 1_000;

/** `POST /api/terminal/wait` (X2): one terminal's children, or named targets. */
export const TerminalWaitRequestSchema = z.object({
  waiter: TerminalSpawnRefSchema,
  targets: z.array(TerminalSpawnRefSchema).min(1).max(16).optional(),
  children: z.boolean().optional(),
  until: z.array(TerminalWaitUntilSchema).min(1).max(4).default(["done", "blocked", "exit"]),
  timeoutMs: z.number().int().min(1).max(TERMINAL_WAIT_MAX_MS),
  /**
   * Children waits only: the `cursor` the previous wait returned. The wait continues
   * from there, so a child event the previous wait did not return is still returned.
   */
  cursor: z.string().regex(/^wc_[a-f0-9]{32}$/).optional(),
}).strict().refine((value) => (value.targets === undefined) !== (value.children !== true), {
  message: "Give either targets or children",
});
export type TerminalWaitRequest = z.infer<typeof TerminalWaitRequestSchema>;

/**
 * Longest text one send types (the gateway's terminal send limit). With a `sender`,
 * the sender envelope counts toward it; a send that no longer fits is refused with 413.
 */
export const TERMINAL_SEND_MAX_CHARS = 8 * 1024;

/** `POST /api/terminal/send` (X3): one terminal, or up to 16 selected by label. */
export const TerminalSendRequestSchema = z.object({
  text: z.string().min(1).max(TERMINAL_SEND_MAX_CHARS),
  to: z.union([
    z.object({ ref: TerminalSpawnRefSchema }).strict(),
    z.object({ labels: TerminalSpawnLabelsSchema }).strict(),
  ]),
  /** Who typed it; shown by the receiving pane as the `matrix.sender` fact. */
  sender: TerminalSpawnRefSchema.optional(),
}).strict();
export type TerminalSendRequest = z.infer<typeof TerminalSendRequestSchema>;

/** One frame of the `terminal.children` stream (X2). */
export const TerminalChildrenEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("child"),
    parent: TerminalSpawnRefSchema,
    child: TerminalSpawnRefSchema,
    state: z.enum(["spawned", "working", "blocked", "done", "exited"]),
    at: z.string().datetime(),
  }).strict(),
  z.object({
    kind: z.literal("wait_cycle"),
    /** The waits that would form the cycle, in order, ending where they start. */
    cycle: z.array(TerminalSpawnRefSchema).min(2).max(64),
    at: z.string().datetime(),
  }).strict(),
]);
export type TerminalChildrenEvent = z.infer<typeof TerminalChildrenEventSchema>;
