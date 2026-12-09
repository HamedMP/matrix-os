import type { Context, Hono } from "hono";
import { sql, type Kysely } from "kysely";
import {
  RABBIT_ACTIVITY_PAGE, RABBIT_RUN_STEPS_MAX, RabbitActivityQuerySchema, RabbitIdSchema, RabbitRunDetailSchema,
  RabbitRunSchema, RabbitRunStepSchema, RabbitTaskIdSchema, approvalReviewFrom, skillLevel,
  type RabbitRun, type RabbitSkill,
} from "@matrix-os/contracts/rabbits";
import { MATRIX_RABBIT_ID, RabbitRoutineDayQuerySchema } from "@matrix-os/contracts/rabbits";
import { projectRoutineDay } from "./routine-projection.js";
import { RabbitError } from "./errors.js";
import { jsonValue } from "./needs-routes.js";
import type { RabbitService } from "./service.js";

type Principal = { userId: string; scopes?: readonly string[] };

interface RunRow {
  task_id: string; created_at: Date | string; active_ms: number | string; status: string; blocked_reason: string | null;
  parent_task_id: string | null; fired: boolean; approval: boolean;
}

/** SQL for "this task has an approval still waiting at `at`": pending and unexpired, the same rule the detail uses. */
function pendingApproval(at: string) {
  return sql<boolean>`EXISTS (SELECT 1 FROM bot_interactions i WHERE i.owner_id = t.owner_id AND i.task_id = t.task_id
    AND i.kind = 'approval' AND i.status = 'pending' AND i.expires_at > ${at})`;
}

function toRun(row: RunRow): RabbitRun | null {
  const parsed = RabbitRunSchema.safeParse({
    taskId: row.task_id, startedAt: new Date(row.created_at).toISOString(),
    tookMs: Number(row.active_ms) > 0 ? Number(row.active_ms) : null,
    trigger: row.fired ? "schedule" : row.parent_task_id ? "hand_off" : "chat",
    status: row.status, ...(row.blocked_reason ? { blockedReason: row.blocked_reason } : {}), pendingApproval: row.approval,
  });
  return parsed.success ? parsed.data : null;
}

/** 3d.3 run history (FR-19, 50 per page) and measured skill bars (A6). R.10 Needs you lives in `needs-routes.ts`. */
export function registerRabbitActivityRoutes(routes: Hono, options: {
  db: Kysely<unknown>;
  rabbits: RabbitService;
  getPrincipal(context: Context): Principal;
}): void {
  const read = (context: Context) => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes("rabbits.read")) throw new RabbitError("forbidden");
    const id = RabbitIdSchema.safeParse(context.req.param("rabbitId"));
    if (!id.success) throw new RabbitError("invalid_request");
    return { userId: value.userId, rabbitId: id.data };
  };
  const json = (context: Context, payload: unknown) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(payload);
  };

  /** R.7 daily routine for all the owner's rabbits (FR-21). Mounted before `/:rabbitId` routes by path shape. */
  routes.get("/api/rabbits/routine", async (context) => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes("rabbits.read")) throw new RabbitError("forbidden");
    const query = RabbitRoutineDayQuerySchema.safeParse(context.req.query());
    if (!query.success) throw new RabbitError("invalid_request");
    const live = await options.rabbits.reconcile(value.userId);
    const day = await projectRoutineDay(options.db, { ownerId: value.userId, rabbitIds: new Set([...live.keys(), MATRIX_RABBIT_ID]), ...query.data });
    return json(context, { date: query.data.date, tz: query.data.tz, ...day });
  });

  routes.get("/api/rabbits/:rabbitId/activity", async (context) => {
    const { userId, rabbitId } = read(context);
    const query = RabbitActivityQuerySchema.safeParse(context.req.query());
    if (!query.success) throw new RabbitError("invalid_request");
    await options.rabbits.get(userId, rabbitId);
    let after: { at: string; id: string } | null = null;
    if (query.data.cursor) {
      try {
        const parsed = JSON.parse(Buffer.from(query.data.cursor, "base64url").toString("utf8")) as { at?: unknown; id?: unknown };
        if (typeof parsed.at !== "string" || !Number.isFinite(Date.parse(parsed.at)) || typeof parsed.id !== "string") throw new RabbitError("invalid_request");
        after = { at: parsed.at, id: parsed.id };
      } catch (error: unknown) {
        if (error instanceof RabbitError) throw error;
        throw new RabbitError("invalid_request");
      }
    }
    const rows = await sql<RunRow>`
      SELECT t.task_id, t.created_at, t.active_ms, t.status, t.blocked_reason, t.parent_task_id,
        EXISTS (SELECT 1 FROM bot_routine_fires f WHERE f.owner_id = t.owner_id AND f.task_id = t.task_id) AS fired,
        ${pendingApproval(new Date().toISOString())} AS approval
      FROM bot_tasks t
      WHERE t.owner_id = ${userId} AND t.bot_id = ${rabbitId}
        ${after ? sql`AND (t.created_at, t.task_id) < (${after.at}::timestamptz, ${after.id})` : sql``}
      ORDER BY t.created_at DESC, t.task_id DESC
      LIMIT ${RABBIT_ACTIVITY_PAGE + 1}`.execute(options.db);
    const page = rows.rows.slice(0, RABBIT_ACTIVITY_PAGE);
    const runs: RabbitRun[] = page.flatMap((row) => {
      const run = toRun(row);
      return run ? [run] : [];
    });
    const last = page.at(-1);
    const nextCursor = rows.rows.length > RABBIT_ACTIVITY_PAGE && last
      ? Buffer.from(JSON.stringify({ at: new Date(last.created_at).toISOString(), id: last.task_id })).toString("base64url") : null;
    return json(context, { runs, nextCursor });
  });

  /** FR-19 selected run: its tool steps (capability and effect, never arguments) and any pending approval. */
  routes.get("/api/rabbits/:rabbitId/activity/:taskId", async (context) => {
    const { userId, rabbitId } = read(context);
    const taskId = RabbitTaskIdSchema.safeParse(context.req.param("taskId"));
    if (!taskId.success) throw new RabbitError("invalid_request");
    await options.rabbits.get(userId, rabbitId);
    const at = new Date().toISOString();
    const row = (await sql<RunRow>`
      SELECT t.task_id, t.created_at, t.active_ms, t.status, t.blocked_reason, t.parent_task_id,
        EXISTS (SELECT 1 FROM bot_routine_fires f WHERE f.owner_id = t.owner_id AND f.task_id = t.task_id) AS fired,
        ${pendingApproval(at)} AS approval
      FROM bot_tasks t WHERE t.owner_id = ${userId} AND t.bot_id = ${rabbitId} AND t.task_id = ${taskId.data}`.execute(options.db)).rows[0];
    const run = row ? toRun(row) : null;
    if (!run) throw new RabbitError("not_found");
    const checkpoints = await sql<{ capability: string | null; effect_class: string; phase: string; created_at: Date | string }>`
      SELECT action->>'capability' AS capability, effect_class, phase, created_at FROM bot_tool_checkpoints
      WHERE owner_id = ${userId} AND task_id = ${taskId.data}
      ORDER BY created_at, checkpoint_id LIMIT ${RABBIT_RUN_STEPS_MAX + 1}`.execute(options.db);
    const steps = checkpoints.rows.slice(0, RABBIT_RUN_STEPS_MAX).flatMap((step) => {
      const parsed = RabbitRunStepSchema.safeParse({ capability: step.capability, effect: step.effect_class, phase: step.phase, at: new Date(step.created_at).toISOString() });
      return parsed.success ? [parsed.data] : [];
    });
    const pending = (await sql<{ interaction_id: string; chat_id: string; revision: number | string; payload: unknown }>`
      SELECT interaction_id, chat_id, revision, payload FROM bot_interactions
      WHERE owner_id = ${userId} AND bot_id = ${rabbitId} AND task_id = ${taskId.data} AND kind = 'approval' AND status = 'pending' AND expires_at > ${at}
      ORDER BY created_at LIMIT 1`.execute(options.db)).rows[0];
    const detail = RabbitRunDetailSchema.parse({
      run, steps, truncated: checkpoints.rows.length > RABBIT_RUN_STEPS_MAX,
      approval: pending ? { interactionId: pending.interaction_id, chatId: pending.chat_id, baseRevision: Number(pending.revision),
        review: approvalReviewFrom(jsonValue(pending.payload)) } : null,
    });
    return json(context, detail);
  });

  routes.get("/api/rabbits/:rabbitId/skills", async (context) => {
    const { userId, rabbitId } = read(context);
    await options.rabbits.get(userId, rabbitId);
    const areas = await sql<{ skill_areas: string[] }>`SELECT skill_areas FROM rabbit_profiles WHERE owner_id = ${userId} AND rabbit_id = ${rabbitId}`.execute(options.db);
    const levels = await sql<{ area: string; points: number; last_caption: string | null }>`
      SELECT area, points, last_caption FROM rabbit_skill_levels WHERE owner_id = ${userId} AND rabbit_id = ${rabbitId} ORDER BY area LIMIT 16`.execute(options.db);
    const byArea = new Map(levels.rows.map((row) => [row.area, row]));
    const names = [...new Set([...(areas.rows[0]?.skill_areas ?? []), ...byArea.keys()])].slice(0, 16);
    const skills: RabbitSkill[] = names.map((area) => {
      const row = byArea.get(area);
      const measured = skillLevel(row?.points ?? 0);
      return { area, level: measured.level, progress: row ? measured.progress : 0, points: row?.points ?? 0, caption: row?.last_caption ?? null };
    });
    return json(context, { skills });
  });
}
