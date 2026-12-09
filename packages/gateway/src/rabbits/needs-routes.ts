import type { Context, Hono, MiddlewareHandler } from "hono";
import { sql, type Kysely } from "kysely";
import {
  MATRIX_RABBIT_ID, RABBIT_ERROR_HTTP, RABBIT_NEED_SNOOZE_MS, RabbitIdSchema, RabbitNeedItemIdSchema, RabbitNeedSnoozeRequestSchema, RabbitNeedsYouItemSchema,
  RabbitRevisionRequestSchema, approvalReviewFrom, blockedTaskItem, rabbitGrantLabel,
  type RabbitNeedGrant, type RabbitNeedsYouItem,
} from "@matrix-os/contracts/rabbits";
import { BotBlockedReasonSchema } from "@matrix-os/contracts/bots";
import type { z } from "zod/v4";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { rabbitActionsForApproval } from "./action-gate.js";
import type { RabbitActionPolicy } from "./action-policy.js";
import { RabbitError } from "./errors.js";
import { RabbitConflictError, type RabbitProfileService } from "./profile-service.js";
import type { RabbitService } from "./service.js";

type Principal = RequestPrincipal & { scopes?: readonly string[] };

/** JSONB comes back parsed from pg and as text from some drivers; anything unreadable reviews in its chat. */
export function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** SQL for "the owner asked to see this item later, and later has not come". */
function snoozed(ownerId: string, rabbitId: string, itemId: ReturnType<typeof sql.ref>, at: string) {
  return sql<boolean>`EXISTS (SELECT 1 FROM rabbit_need_snoozes s WHERE s.owner_id = ${ownerId} AND s.rabbit_id = ${rabbitId}
    AND s.item_id = ${itemId} AND s.snoozed_until > ${at})`;
}

/**
 * R.10 Needs you: one item per blocking condition, each with one primary fix (FR-15), and the two fixes that live
 * here. "Grant and continue" saves a standing Allow for the class of the pending call; "Ask me later" hides an item
 * for an hour. Approving the call itself ("Grant once", and the second half of "Grant and continue") stays with
 * the interaction, which admits the task's continuation.
 */
export function registerRabbitNeedsRoutes(routes: Hono, options: {
  db: Kysely<unknown>;
  rabbits: RabbitService;
  profiles: RabbitProfileService;
  policy: Pick<RabbitActionPolicy, "grantable">;
  getPrincipal(context: Context): Principal;
  limit: MiddlewareHandler;
  now?: () => Date;
}): void {
  const now = options.now ?? (() => new Date());
  const rabbitId = (context: Context) => {
    const id = RabbitIdSchema.safeParse(context.req.param("rabbitId"));
    if (!id.success) throw new RabbitError("invalid_request");
    return id.data;
  };
  const itemId = (context: Context) => {
    const id = RabbitNeedItemIdSchema.safeParse(context.req.param("itemId"));
    if (!id.success) throw new RabbitError("invalid_request");
    return id.data;
  };
  const scoped = (context: Context, scope: "rabbits.read" | "rabbits.write") => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes(scope)) throw new RabbitError("forbidden");
    return value;
  };
  const body = async <S extends z.ZodType>(context: Context, schema: S): Promise<z.infer<S>> => {
    const parsed = schema.safeParse(await context.req.json());
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  const json = (context: Context, payload: unknown, status: 200 | 409 = 200) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(payload, status);
  };

  /**
   * Why a call of these classes can only be granted once, or null when a standing Allow may be saved for it.
   * The rabbit is the built-in assistant: its runtime does not read the rabbit record's rules (autonomy edits are
   * refused for it too), so a standing rule there would promise something nothing enforces.
   */
  const onceOnlyReason = (ownerId: string, botId: string, actions: readonly string[]) =>
    botId === MATRIX_RABBIT_ID && actions.length > 0 ? Promise.resolve("rules" as const) : options.policy.grantable({ ownerId, botId, actions });

  /** What the fix strip grants for a pending approval: the classes of its call, and whether they may stand. */
  async function grantFor(ownerId: string, rabbit: { rabbitId: string; name: string }, payload: unknown): Promise<RabbitNeedGrant> {
    const actions = rabbitActionsForApproval(payload);
    const onceOnly = await onceOnlyReason(ownerId, rabbit.rabbitId, actions);
    const actionClasses = onceOnly ? [] : actions;
    return { persistent: !onceOnly, actionClasses, label: rabbitGrantLabel({ name: rabbit.name, actionClasses }), ...(onceOnly ? { onceOnly } : {}) };
  }

  async function listItems(ownerId: string, rabbit: { rabbitId: string; name: string }, at: string): Promise<RabbitNeedsYouItem[]> {
    const interactions = await sql<{ interaction_id: string; chat_id: string; kind: string; revision: number | string; created_at: Date | string; preview: string | null; payload: unknown }>`
      SELECT i.interaction_id, i.chat_id, i.kind, i.revision, i.created_at, i.payload->>'preview' AS preview, i.payload FROM bot_interactions i
      WHERE i.owner_id = ${ownerId} AND i.bot_id = ${rabbit.rabbitId} AND i.status = 'pending' AND i.expires_at > ${at}
        AND (i.blocking OR i.kind IN ('approval', 'account_choice', 'connect_request'))
        AND NOT ${snoozed(ownerId, rabbit.rabbitId, sql.ref("i.interaction_id"), at)}
      ORDER BY i.created_at LIMIT 10`.execute(options.db);
    const blocked = await sql<{ task_id: string; chat_id: string; blocked_reason: string; updated_at: Date | string }>`
      SELECT t.task_id, t.chat_id, t.blocked_reason, t.updated_at FROM bot_tasks t
      WHERE t.owner_id = ${ownerId} AND t.bot_id = ${rabbit.rabbitId} AND t.status = 'blocked' AND t.blocked_reason IS NOT NULL
        AND NOT ${snoozed(ownerId, rabbit.rabbitId, sql.ref("t.task_id"), at)}
      ORDER BY t.updated_at LIMIT 10`.execute(options.db);
    const items: RabbitNeedsYouItem[] = [];
    for (const row of interactions.rows) {
      const since = new Date(row.created_at).toISOString();
      // The cause is a short summary; Approve is offered only with the whole action (`review`) in front of the owner.
      const flat = row.preview?.replace(/\s+/g, " ").trim() ?? "";
      const preview = flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
      const payload = row.kind === "approval" ? jsonValue(row.payload) : null;
      const review = row.kind === "approval" ? approvalReviewFrom(payload) : null;
      const item = row.kind === "approval"
        ? { itemId: row.interaction_id, need: "permissions" as const, title: "Approve before it continues", cause: preview || "It wants to take a step that needs your OK.",
          fix: { kind: "approve" as const, chatId: row.chat_id, interactionId: row.interaction_id, baseRevision: Number(row.revision),
            ...(review ? { review, grant: await grantFor(ownerId, rabbit, payload) } : {}) }, since }
        : row.kind === "question"
          ? { itemId: row.interaction_id, need: "information" as const, title: "It has a question", cause: "It is waiting for your answer before it continues.",
            fix: { kind: "answer" as const, chatId: row.chat_id }, since }
          : { itemId: row.interaction_id, need: "access" as const, title: "It needs an account", cause: "Pick or connect the account it should use.",
            fix: { kind: "connect" as const, chatId: row.chat_id }, since };
      const parsed = RabbitNeedsYouItemSchema.safeParse(item);
      if (parsed.success) items.push(parsed.data);
    }
    for (const row of blocked.rows) {
      const reason = BotBlockedReasonSchema.safeParse(row.blocked_reason);
      if (reason.success) items.push(blockedTaskItem({ taskId: row.task_id, chatId: row.chat_id, reason: reason.data, since: new Date(row.updated_at).toISOString() }));
    }
    return items;
  }

  routes.get("/api/rabbits/:rabbitId/needs/items", async (context) => {
    const { userId } = scoped(context, "rabbits.read");
    const rabbit = await options.rabbits.get(userId, rabbitId(context));
    return json(context, { items: await listItems(userId, rabbit, now().toISOString()) });
  });

  /**
   * "Grant and continue", FR-16 human-only: an owner session, never a token, configured identity or run bearer.
   * The classes come from the pending approval this owner holds for this rabbit; the body carries only the profile
   * revision the owner saw. A stale revision answers 409 with the current profile, like every profile edit.
   */
  routes.post("/api/rabbits/:rabbitId/needs/items/:itemId/grant", options.limit, async (context) => {
    const value = options.getPrincipal(context);
    if (value.scopes || !isInteractiveOwnerPrincipal(context, value)) throw new RabbitError("forbidden");
    const id = rabbitId(context);
    const item = itemId(context);
    const request = await body(context, RabbitRevisionRequestSchema);
    await options.rabbits.get(value.userId, id);
    const pending = (await sql<{ payload: unknown }>`
      SELECT payload FROM bot_interactions
      WHERE owner_id = ${value.userId} AND bot_id = ${id} AND interaction_id = ${item} AND responder_actor_id = ${value.userId}
        AND kind = 'approval' AND status = 'pending' AND expires_at > ${now().toISOString()}`.execute(options.db)).rows[0];
    if (!pending) throw new RabbitError("not_found");
    const payload = jsonValue(pending.payload);
    const actions = rabbitActionsForApproval(payload);
    // The same answer the item showed: no standing rule for a call that only offers Grant once.
    if (!approvalReviewFrom(payload) || await onceOnlyReason(value.userId, id, actions)) throw new RabbitError("invalid_request");
    try {
      return json(context, await options.profiles.allowActions(value.userId, id, request.baseRevision, actions));
    } catch (error: unknown) {
      if (!(error instanceof RabbitConflictError)) throw error;
      return json(context, { code: "conflict", message: RABBIT_ERROR_HTTP.conflict.message, current: error.current }, 409);
    }
  });

  /** "Ask me later": only for an item the list shows now, for a fixed hour, for this owner alone. */
  routes.post("/api/rabbits/:rabbitId/needs/items/:itemId/snooze", options.limit, async (context) => {
    const { userId } = scoped(context, "rabbits.write");
    const id = rabbitId(context);
    const item = itemId(context);
    await body(context, RabbitNeedSnoozeRequestSchema);
    const rabbit = await options.rabbits.get(userId, id);
    const at = now();
    if (!(await listItems(userId, rabbit, at.toISOString())).some((listed) => listed.itemId === item)) throw new RabbitError("not_found");
    const snoozedUntil = new Date(at.getTime() + RABBIT_NEED_SNOOZE_MS).toISOString();
    await options.db.transaction().execute(async (trx) => {
      // Rows that have run out hide nothing; clearing them on every write keeps the table bounded by live items.
      await sql`DELETE FROM rabbit_need_snoozes WHERE snoozed_until <= ${at.toISOString()}`.execute(trx);
      await sql`INSERT INTO rabbit_need_snoozes (owner_id, rabbit_id, item_id, snoozed_until, created_at)
        VALUES (${userId}, ${id}, ${item}, ${snoozedUntil}, ${at.toISOString()})
        ON CONFLICT (owner_id, rabbit_id, item_id) DO UPDATE SET snoozed_until = EXCLUDED.snoozed_until`.execute(trx);
    });
    return json(context, { itemId: item, snoozedUntil });
  });
}
