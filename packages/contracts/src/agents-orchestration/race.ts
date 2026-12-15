import { z } from "zod/v4";
import { ClientRequestIdSchema } from "./inbox.js";
import { NodeIdSchema, SpawnHarnessSchema } from "./spawn.js";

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
  /** Generic reason when failed ("worktree", "spawn", "crash"); never raw errors. */
  failure: z.enum(["worktree", "spawn", "crash"]).nullable(),
  metrics: RaceMetricsSchema,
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
