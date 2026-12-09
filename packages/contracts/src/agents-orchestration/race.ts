import { z } from "zod/v4";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";
import { NodeIdSchema, SpawnHarnessSchema } from "#agents-orchestration/spawn";

/** Race 2–4 agents on one task, each in its own worktree (spec 2782 RAC-1..9). */
export const RACE_MIN_ENTRIES = 2;
export const RACE_MAX_ENTRIES = 4;
export const RACE_MAX_CONCURRENT = 3;
const RaceHarnessSchema = SpawnHarnessSchema.exclude(["shell"]);

export const RaceEntryInputSchema = z.object({
  harness: RaceHarnessSchema,
  model: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:/-]+$/).optional(),
  computerId: z.string().min(1).max(64).optional(),
}).strict();

export const CreateRaceRequestSchema = z.object({
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  task: z.string().min(1).max(8_000),
  baseRef: z.string().min(1).max(200).regex(/^[A-Za-z0-9._/-]+$/).refine((ref) => !ref.includes("..") && !ref.startsWith("-"), { message: "Invalid ref" }).optional(),
  entries: z.array(RaceEntryInputSchema).min(RACE_MIN_ENTRIES).max(RACE_MAX_ENTRIES),
  /** Parsed into argv server-side (B2); no shell. */
  testCommand: z.string().min(1).max(512).optional(),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export type CreateRaceRequest = z.infer<typeof CreateRaceRequestSchema>;

/** RAC-3: an unknown value is null and renders "—", never 0. */
export const RaceMetricsSchema = z.object({
  timeMs: z.number().int().min(0).nullable(),
  costUsd: z.number().min(0).nullable(),
  tokens: z.number().int().min(0).nullable(),
  testsPassed: z.number().int().min(0).nullable(),
  testsTotal: z.number().int().min(0).nullable(),
  /** RAC-4: the test command finished (counts stay null when no parser read its output). */
  testsRan: z.boolean().optional(),
  /** Its exit code; null when it timed out or could not start. */
  testsExitCode: z.number().int().nullable().optional(),
  filesChanged: z.number().int().min(0).nullable(),
  additions: z.number().int().min(0).nullable(),
  deletions: z.number().int().min(0).nullable(),
}).strict();
export type RaceMetrics = z.infer<typeof RaceMetricsSchema>;

export const RaceEntryStateSchema = z.enum(["pending", "running", "done", "failed"]);
export const RaceEntrySchema = z.object({
  id: z.string().uuid(),
  harness: RaceHarnessSchema,
  model: z.string().max(64).nullable(),
  branch: z.string().max(200),
  nodeId: NodeIdSchema.nullable(),
  workspaceId: z.string().max(128).nullable(),
  tabId: z.string().max(128).nullable(),
  state: RaceEntryStateSchema,
  /** Generic reason when failed ("worktree", "spawn", "crash", "exit" = the agent exited with an error); never raw errors. */
  failure: z.enum(["worktree", "spawn", "crash", "exit"]).nullable(),
  metrics: RaceMetricsSchema,
  /** RAC-6: after a pick, a losing worktree is "removed", or "kept" when removing it could lose work. */
  worktreeState: z.enum(["removed", "kept"]).nullable().optional(),
}).strict();
export type RaceEntry = z.infer<typeof RaceEntrySchema>;

export const RaceStateSchema = z.enum(["running", "finished", "picked", "cancelled"]);
export const RaceSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string(),
  task: z.string(),
  baseRef: z.string(),
  baseCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  testCommand: z.string().nullable(),
  state: RaceStateSchema,
  winnerEntryId: z.string().uuid().nullable(),
  /** RAC-7: the branch built from picked hunks, once merged. */
  mergedBranch: z.string().max(200).nullable().optional(),
  entries: z.array(RaceEntrySchema).max(RACE_MAX_ENTRIES),
  revision: z.number().int().min(1),
  createdAt: z.string(),
}).strict();
export type Race = z.infer<typeof RaceSchema>;

/** RAC-6: keep one branch. Without tests run on the winner the person confirms "No tests ran" (vacuous-truth rule). */
export const PickRaceRequestSchema = z.object({
  entryId: z.string().uuid(),
  baseRevision: z.number().int().min(1),
  confirmNoTests: z.boolean().default(false),
}).strict();
export const UnpickRaceRequestSchema = z.object({ baseRevision: z.number().int().min(1) }).strict();
/** Losing worktrees are removed after this undo window; their branches stay (RAC-6). */
export const RACE_PICK_UNDO_MS = 5_000;

export const RaceBenchmarkSchema = z.object({
  id: z.string().uuid(),
  raceId: z.string().uuid(),
  projectId: z.string(),
  task: z.string(),
  baseCommit: z.string().nullable(),
  testCommand: z.string().nullable(),
  entries: z.array(RaceEntryInputSchema).min(RACE_MIN_ENTRIES).max(RACE_MAX_ENTRIES),
  createdAt: z.string(),
}).strict();
export type RaceBenchmark = z.infer<typeof RaceBenchmarkSchema>;

export const RaceResponseSchema = z.object({ race: RaceSchema, replayed: z.boolean().optional() }).strict();
export const RacesListResponseSchema = z.object({ races: z.array(RaceSchema).max(50) }).strict();

/** RAC-5: the best value per metric is highlighted only when at least two entries have a value. */
export function bestEntryIds(entries: readonly RaceEntry[], metric: keyof RaceMetrics, prefer: "min" | "max"): string[] {
  const known = entries.filter((entry) => entry.metrics[metric] !== null);
  if (known.length < 2) return [];
  const values = known.map((entry) => entry.metrics[metric] as number);
  const best = prefer === "min" ? Math.min(...values) : Math.max(...values);
  return known.filter((entry) => entry.metrics[metric] === best).map((entry) => entry.id);
}

/** RAC-5 compare diffs: per file, each racer's hunks (ids are stable for a given diff). */
export const RaceDiffHunkSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  oldStart: z.number().int().min(0), oldLines: z.number().int().min(0),
  newStart: z.number().int().min(0), newLines: z.number().int().min(0),
  additions: z.number().int().min(0), deletions: z.number().int().min(0),
  lines: z.array(z.string().max(2_000)).max(400),
  truncated: z.boolean(),
}).strict();
export type RaceDiffHunk = z.infer<typeof RaceDiffHunkSchema>;
export const RaceDiffSchema = z.object({
  files: z.array(z.object({
    path: z.string().max(1_024),
    entries: z.array(z.object({ entryId: z.string().uuid(), hunks: z.array(RaceDiffHunkSchema).max(50) }).strict()).max(RACE_MAX_ENTRIES),
  }).strict()).max(200),
  /** Racers whose diff could not be read (no worktree yet, git failed): never shown as "no changes". */
  unavailableEntryIds: z.array(z.string().uuid()).max(RACE_MAX_ENTRIES),
}).strict();
export type RaceDiff = z.infer<typeof RaceDiffSchema>;

/** RAC-7: merge the picked hunks into race/<id6>/merged; overlaps block and are listed. */
export const MergeRaceRequestSchema = z.object({
  hunks: z.array(z.object({ entryId: z.string().uuid(), hunkId: z.string().regex(/^[0-9a-f]{16}$/) }).strict()).min(1).max(500),
}).strict();
export type MergeRaceRequest = z.infer<typeof MergeRaceRequestSchema>;
export const MergeRaceResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("merged"), branch: z.string().max(200), commit: z.string().regex(/^[0-9a-f]{40}$/) }).strict(),
  z.object({
    state: z.literal("conflict"),
    conflicts: z.array(z.object({ path: z.string().max(1_024), hunks: z.array(z.object({ entryId: z.string().uuid(), hunkId: z.string() }).strict()).max(500) }).strict()).max(200),
  }).strict(),
]);
export type MergeRaceResult = z.infer<typeof MergeRaceResultSchema>;
export const RaceDiffResponseSchema = z.object({ diff: RaceDiffSchema }).strict();
export const MergeRaceResponseSchema = z.object({ result: MergeRaceResultSchema }).strict();
