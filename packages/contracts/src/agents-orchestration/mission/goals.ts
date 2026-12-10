import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { z } from "zod/v4";
import { NodeIdSchema, SpawnHarnessSchema } from "#agents-orchestration/spawn";

/**
 * Mission control Board (spec 2782 mission-control.md, Figma 85.1, 85.2, 85.13). A goal is one tracked
 * deliverable (a workstream, a stack); its row state is derived on the server from layers, PR status,
 * stall detection and open inbox items.
 */

export const MissionId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const MissionTimestamp = z.string().datetime();

/** Sorted failed > needs-you > stalled > done > on-track, then by last activity. */
export const GOAL_ROW_STATES = ["failed", "needs_you", "stalled", "done", "on_track"] as const;
export const GoalRowStateSchema = z.enum(GOAL_ROW_STATES);
export type GoalRowState = z.infer<typeof GoalRowStateSchema>;

export const GoalLayerStateSchema = z.enum(["planned", "in_progress", "review", "merged", "abandoned"]);
export const CiStateSchema = z.enum(["pass", "fail", "running", "unknown"]);
export const FindingSeveritySchema = z.enum(["P0", "P1", "P2", "P3", "unrated"]);
export const QaSurfaceSchema = z.enum(["web_desktop", "electron", "web_canvas", "mobile"]);
export const QaResultSchema = z.enum(["pass", "fail", "not_reported"]);

/** Where a value came from and when ("from GitHub · 2m ago"). Unknown values are null, shown as —. */
export const SourceStampSchema = z.strictObject({
  source: z.enum(["github", "agents", "owner"]),
  observedAt: MissionTimestamp,
  stale: z.boolean(),
});

export const GoalLayerSchema = z.strictObject({
  ordinal: z.number().int().min(1).max(20),
  title: z.string().max(120),
  prNumber: z.number().int().positive().nullable(),
  branch: z.string().max(255).nullable(),
  state: GoalLayerStateSchema,
  reviewScore: z.number().int().min(0).max(5).nullable(),
  ci: CiStateSchema,
});
export type GoalLayer = z.infer<typeof GoalLayerSchema>;

export const GoalFindingSchema = z.strictObject({
  severity: FindingSeveritySchema,
  title: z.string().max(160),
  path: z.string().max(512).nullable(),
  line: z.number().int().positive().nullable(),
  prNumber: z.number().int().positive().nullable(),
});

export const GoalSummarySchema = z.strictObject({
  id: MissionId,
  title: z.string().min(1).max(80),
  /** "6 agents · Stacks A–C · 2 computers". */
  subtitle: z.string().max(120),
  state: GoalRowStateSchema,
  specPath: z.string().max(512).nullable(),
  /** "spec ✓", "spec · change" (changed since the layers were planned), or "—". */
  specState: z.enum(["ok", "changed", "missing"]),
  specChangedAt: MissionTimestamp.nullable(),
  layersDone: z.number().int().min(0).max(20),
  layersPlanned: z.number().int().min(0).max(20),
  /** "#4120 stack · 5/5 · CI ✓ · 5 merged", or null when GitHub never answered. */
  prLine: z.string().max(160).nullable(),
  ci: CiStateSchema,
  findingsLine: z.string().max(80).nullable(),
  qa: QaResultSchema,
  /** "Stalled 42m · ws9-d2 no progress", "6m ago · ws1-c2 pushed". */
  lastActivity: z.string().max(160),
  needsYouCount: z.number().int().nonnegative(),
  agentCount: z.number().int().nonnegative(),
  stamp: SourceStampSchema,
  revision: z.number().int().nonnegative(),
});
export type GoalSummary = z.infer<typeof GoalSummarySchema>;

export const ProgramSummarySchema = z.strictObject({
  id: MissionId,
  name: z.string().min(1).max(80),
  goalCount: z.number().int().nonnegative(),
  agentCount: z.number().int().nonnegative(),
  computerCount: z.number().int().nonnegative(),
  counts: z.strictObject({ on_track: z.number().int().nonnegative(), stalled: z.number().int().nonnegative(), needs_you: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), done: z.number().int().nonnegative() }),
  /** False when GitHub is not connected on the program's computer ("Connect GitHub"). */
  githubConnected: z.boolean(),
});
export type ProgramSummary = z.infer<typeof ProgramSummarySchema>;

export const GoalsListRequestSchema = z.strictObject({
  programId: MissionId.optional(),
  cursor: z.string().max(256).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type GoalsListRequest = z.input<typeof GoalsListRequestSchema>;

export const GoalsListResponseSchema = z.strictObject({
  programs: z.array(ProgramSummarySchema).max(50),
  program: ProgramSummarySchema.nullable(),
  goals: z.array(GoalSummarySchema).max(100),
  nextCursor: z.string().max(256).nullable(),
});
export type GoalsListResponse = z.infer<typeof GoalsListResponseSchema>;

export const GoalChildSchema = z.strictObject({
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
  nodeId: NodeIdSchema,
  label: z.string().max(80),
  harness: z.string().max(32),
  state: z.enum(["working", "blocked", "finished_unread", "failed", "done"]),
  computerName: z.string().max(64),
  /** "own worktree", "tab". */
  placement: z.string().max(60).nullable(),
  /** The last output line or "no output for 42m"; never raw terminal bytes. */
  lastLine: z.string().max(160).nullable(),
});

/** Where each drawer block came from ("from GitHub · 2m ago", "visual-qa pane · 1h ago"). */
export const GoalSourcesSchema = z.strictObject({
  layers: SourceStampSchema,
  findings: z.string().max(60),
  qa: z.strictObject({ label: z.string().max(60), at: MissionTimestamp }).nullable(),
  agentsAt: MissionTimestamp.nullable(),
});

/** What a destroyed job computer left behind (85.22, capacity-and-job-computers.md JC-4). */
export const GoalArchiveSchema = z.strictObject({
  allocationOnly: z.literal(true).optional(),
  jobComputerId: MissionId,
  jobLabel: z.string().max(64),
  destroyedAt: MissionTimestamp,
  costMinor: z.number().int().nonnegative(),
  budgetMinor: z.number().int().nonnegative(),
  /** "Merged #4230 · verified archive saved." */
  outcome: z.string().max(160),
  verified: z.boolean(),
  keptUntil: MissionTimestamp.nullable(),
  items: z.array(z.strictObject({
    kind: z.enum(["bundle", "logs", "tests", "screenshots", "lessons", "pages"]),
    label: z.string().max(120),
    /** "12 MB", "kept", "in Postgres". */
    size: z.string().max(40),
  })).max(12),
  /** The owner computer with headroom to resume on; null when none has room. */
  resumeComputer: z.strictObject({ computerId: z.string().min(1).max(128), name: z.string().max(64) }).nullable(),
});
export type GoalArchive = z.infer<typeof GoalArchiveSchema>;

export const GoalCreateRequestSchema = z.strictObject({
  programId: MissionId,
  title: z.string().trim().min(1).max(80),
  specPath: z.string().max(512).optional(),
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[\w.-]{1,100}$/).optional(),
  computerId: z.string().min(1).max(128),
  plannedLayers: z.number().int().min(0).max(20).default(0),
});
export type GoalCreateRequest = z.input<typeof GoalCreateRequestSchema>;

const BoardSpecPathSchema = z.string().min(1).max(512).refine(path =>
    !/[\\:\x00-\x1f]/.test(path) && path.split("/").every(part => !!part && part !== "." && part !== ".."));

export const BoardProgramCreateRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/),
  clientRequestId: z.uuid(),
  specPath: BoardSpecPathSchema.optional(),
});
export type BoardProgramCreateRequest = z.infer<typeof BoardProgramCreateRequestSchema>;

export const BoardProgramSchema = z.strictObject({
  id: MissionId, name: z.string().min(1).max(64),
  specPath: BoardSpecPathSchema.nullable(), specComputerId: MissionId.nullable(),
});
export type BoardProgram = z.infer<typeof BoardProgramSchema>;

/** The Board records these settings before any agents start. Paths are relative to the spec computer. */
export const BoardGoalCreateRequestSchema = GoalCreateRequestSchema.omit({ computerId: true }).extend({
  /** Omit to file under the owner's default Board program. */
  programId: MissionId.optional(),
  clientRequestId: z.string().uuid(),
  specPath: BoardSpecPathSchema.optional(),
  specComputerId: MissionId.optional(),
  computerIds: z.array(MissionId).min(1).max(16).refine(ids => new Set(ids).size === ids.length),
  agentMix: z.array(z.strictObject({ harness: SpawnHarnessSchema.exclude(["shell"]), count: z.number().int().min(1).max(8) }))
    .min(1).max(6).refine(mix => new Set(mix.map(entry => entry.harness)).size === mix.length && mix.reduce((sum, entry) => sum + entry.count, 0) <= 16),
  needsYouRouting: z.enum(["inbox", "inbox_phone", "parent"]),
  stopAt: z.strictObject({ budgetMinor: z.number().int().positive().max(5000).nullable(), maxHours: z.number().int().positive().max(8).nullable() }),
}).refine(input => Boolean(input.specPath) === Boolean(input.specComputerId));
export type BoardGoalCreateRequest = z.input<typeof BoardGoalCreateRequestSchema>;

/** The requested team and placement. Live agentCount is reported separately. */
export function plannedGoalSubtitle(plan: Pick<BoardGoalCreateRequest, "agentMix" | "computerIds">,
  computers: readonly { computerId: string; name: string }[]): string {
  const count = plan.agentMix.reduce((total, entry) => total + entry.count, 0);
  const team = count === 1 ? "1 agent" : `${count} agents`;
  const names = plan.computerIds.map(id => computers.find(computer => computer.computerId === id)?.name.trim());
  const named = `${team} · ${names.join(", ")}`;
  if (names.every(Boolean) && named.length <= 120) return named;
  const targets = plan.computerIds.length;
  return `${team} · ${targets === 1 ? "1 computer" : `${targets} computers`}`;
}

export const BoardGoalPlanSchema = BoardGoalCreateRequestSchema.safeExtend({ programId: MissionId });

export const GoalDetailSchema = z.strictObject({
  goal: GoalSummarySchema,
  plan: BoardGoalPlanSchema.optional(),
  orchestration: z.strictObject({
    state: z.enum(["awaiting_approval", "approved", "paused", "expired"]),
    allPaused: z.boolean(),
  }).optional(),
  /** "Studio v2 launch · 4 agents · build-server, Main computer". */
  context: z.string().max(160),
  stall: z.strictObject({
    since: MissionTimestamp,
    /** The agent that stopped ("ws9-d2-runs"). */
    reason: z.string().max(160),
    /** "Idle since 13:58 · Claude Max 96%." */
    detail: z.string().max(160),
    /** The recommended Move target, for "Move to Codex…"; null when none is ready. */
    moveToLabel: z.string().max(40).nullable(),
  }).nullable(),
  layers: z.array(GoalLayerSchema).max(20),
  findings: z.array(GoalFindingSchema).max(20),
  qa: z.array(z.strictObject({ surface: QaSurfaceSchema, result: QaResultSchema })).max(4),
  children: z.array(GoalChildSchema).max(50),
  sources: GoalSourcesSchema,
  archive: GoalArchiveSchema.nullable(),
});
export type GoalDetail = z.infer<typeof GoalDetailSchema>;

export const GoalArchiveRequestSchema = z.strictObject({ goalId: MissionId, baseRevision: z.number().int().nonnegative() });
