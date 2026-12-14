import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  CreateScheduleSchema, ScheduleListSchema, ScheduleRunSchema, ScheduleSchema, SCHEDULE_LIMITS,
} from "@matrix-os/contracts/schedules";

/**
 * Studio Schedules (Figma 3e.1–3e.4, spec 2796): the computer's gateway cron jobs and WS-4 bot routines as one
 * schedule list, with their runs. Served by the computer's gateway (gated by `studio_v2_agents`). Cron jobs are
 * created, paused, deleted and run here; routines are paused and resumed here (on their revision; a stale one is
 * `conflict`) but created, edited and archived through their own review flow, so `schedules.delete` and
 * `schedules.run` answer `invalid_request` for a routine.
 */
export const SCOPES = {
  "schedules.read": { tier: "ordinary", title: "See your schedules and what their runs did", warning: "" },
  "schedules.write": {
    tier: "risky", title: "Create, pause, run and delete your schedules",
    warning: "This can start Matrix agent runs on your computer, now or on a schedule.",
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

function call<Scope extends keyof typeof SCOPES, Input extends z.core.$ZodType, Output extends z.core.$ZodType>(
  scope: Scope, input: Input, output: Output,
) {
  return { since: 1, kind: "call", target: "gateway", surfaces: "all", scope, input, output } as const;
}

const ScheduleId = ScheduleSchema.shape.id;
const ScheduleRef = z.strictObject({ scheduleId: ScheduleId });
const RevisionRef = z.strictObject({ scheduleId: ScheduleId, baseRevision: ScheduleSchema.shape.revision });
const RunsCursor = z.iso.datetime({ offset: true });

export const SchedulesRunsInputSchema = z.strictObject({
  /** One schedule's runs; all schedules when absent. */
  scheduleId: ScheduleId.optional(),
  /** Runs that started before this instant (the previous page's `nextCursor`). */
  cursor: RunsCursor.optional(),
});
export const SchedulesRunsOutputSchema = z.strictObject({
  items: z.array(ScheduleRunSchema).max(SCHEDULE_LIMITS.runsMax),
  nextCursor: RunsCursor.nullable(),
});

export const OPERATIONS = {
  "schedules.list": call("schedules.read", z.strictObject({}), ScheduleListSchema),
  "schedules.runs": call("schedules.read", SchedulesRunsInputSchema, SchedulesRunsOutputSchema),
  "schedules.create": call("schedules.write", CreateScheduleSchema, ScheduleSchema),
  "schedules.pause": call("schedules.write", RevisionRef, ScheduleSchema),
  "schedules.resume": call("schedules.write", RevisionRef, ScheduleSchema),
  "schedules.delete": call("schedules.write", ScheduleRef, z.strictObject({ deleted: z.literal(true) })),
  "schedules.run": call("schedules.write", ScheduleRef, ScheduleRunSchema),
} as const satisfies Record<string, Omit<Extract<AppOsOperation, { kind: "call" }>, "scope"> & { scope: keyof typeof SCOPES }>;

const read = ["app", "view", "token"] as const;
const write = ["token"] as const;
function binding<Grantees extends PublicApiBinding["grantableTo"]>(title: string, grantableTo: Grantees) {
  return { title, stability: "beta", grantableTo, http: true } as const;
}

export const BINDINGS = {
  "schedules.list": binding("List schedules", read),
  "schedules.runs": binding("List schedule runs", read),
  "schedules.create": binding("Create a schedule", write),
  "schedules.pause": binding("Pause a schedule", write),
  "schedules.resume": binding("Resume a schedule", write),
  "schedules.delete": binding("Delete a schedule", write),
  "schedules.run": binding("Run a schedule now", write),
} as const satisfies Record<string, PublicApiBinding>;
