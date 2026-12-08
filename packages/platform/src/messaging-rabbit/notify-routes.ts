import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely, Transaction } from "kysely";
import { z } from "zod/v4";
import { MatrixComputerHandleSchema, MessagingNotifyRequestSchema, RabbitPreferencesSchema, RabbitPreferencesUpdateSchema, SyncRuntimeSlotSchema, type MessagingErrorCode } from "@matrix-os/contracts";
import type { PlatformDB } from "../db.js";
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from "../platform-token.js";
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from "../account-deletion/admission.js";
import type { MessagingFeatureGate } from "./feature-gate.js";
import type { DeliveryOutcome, OutboxItem, RabbitOutbox, RabbitOutboxDatabase } from "./outbox.js";

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 409 | 413 | 422 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}
async function json(c: Context): Promise<unknown> {
  try { return await c.req.json(); } catch (error: unknown) {
    if (error instanceof Error && error.name === "BodyLimitError") throw error;
    return null;
  }
}

const NotifyRuntimeHeaders = z.object({
  handle: MatrixComputerHandleSchema,
  machineId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  runtimeSlot: SyncRuntimeSlotSchema,
  authorization: z.string().regex(/^Bearer [a-f0-9]{64}$/),
});

/**
 * WS-4/WS-6 producers send Bearer MATRIX_SYNC_RUNTIME_TOKEN plus x-matrix-handle,
 * x-matrix-machine-id and x-matrix-runtime-slot from their provisioned identity.
 */
export async function authenticateNotifyMachine(c: Context, db: PlatformDB, platformSecret: string): Promise<{ ownerId: string } | null> {
  if (platformSecret.length < 32) return null;
  const parsed = NotifyRuntimeHeaders.safeParse({
    handle: c.req.header("x-matrix-handle"), machineId: c.req.header("x-matrix-machine-id"),
    runtimeSlot: c.req.header("x-matrix-runtime-slot"), authorization: c.req.header("authorization"),
  });
  if (!parsed.success) return null;
  const { authorization, ...identity } = parsed.data;
  await db.ready;
  const executor = db.executor;
  const machine = await executor.selectFrom("user_machines").select(["clerk_user_id", "runtime_token_epoch"])
    .where("machine_id", "=", identity.machineId).where("handle", "=", identity.handle).where("runtime_slot", "=", identity.runtimeSlot)
    .where("status", "=", "running").where("activation_state", "=", "authorized").where("deleted_at", "is", null)
    .$if(executor.isTransaction, (query) => query.forShare()).executeTakeFirst();
  if (!machine || !timingSafeTokenEquals(authorization.slice(7), buildPlatformSyncVerificationToken(identity, platformSecret, machine.runtime_token_epoch))) return null;
  return { ownerId: machine.clerk_user_id };
}

/**
 * Spec 2795 C4 (R-W6). `POST /internal/messaging/notify`: the owner computer (WS-4 inbox items, WS-6
 * `rabbit.needs_you`, routines) asks the rabbit to message first. The owner comes from the machine's
 * credentials, never from the body. `GET/PUT /api/messaging/rabbit/preferences`: the owner's voice,
 * message-first and quiet-hours settings (Clerk owner; exact Origin on writes; revision-checked).
 */
export function createNotifyRoutes(options: {
  outbox: RabbitOutbox; gate: MessagingFeatureGate; publicOrigin: string; db: PlatformDB; env: NodeJS.ProcessEnv;
  authenticateMachine(c: Context, db: PlatformDB): Promise<{ ownerId: string } | null>;
  resolveOwner(c: Context): Promise<string | null>;
}): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });

  app.post("/internal/messaging/notify", limit, async (c) => {
    try {
      const machine = await options.authenticateMachine(c, options.db);
      if (!machine) return fail(c, "forbidden", 401);
      if (!await options.gate.isEnabled("studio_v2_messaging", machine.ownerId)) return fail(c, "unavailable", 503);
      const input = MessagingNotifyRequestSchema.safeParse(await json(c));
      if (!input.success) return fail(c, "invalid", 422);
      const status = await withAccountDeletionAdmission(options.db, machine.ownerId, async (trx) => {
        // The authorized runtime may have changed during flag evaluation or while waiting for the owner lock.
        const live = await options.authenticateMachine(c, trx);
        if (live?.ownerId !== machine.ownerId) return null;
        return options.outbox.enqueue(machine.ownerId, input.data, trx.executor as unknown as Transaction<RabbitOutboxDatabase>);
      }, options.env);
      if (status === null) return fail(c, "forbidden", 401);
      c.header("Cache-Control", "no-store");
      return c.json({ status });
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      if (error instanceof AccountDeletionAdmissionError) return fail(c, "conflict", 409);
      console.warn("[messaging] notification admission failed", error instanceof Error ? error.name : "UnknownError");
      return fail(c, "unavailable", 503);
    }
  });

  const owner = async (c: Context, write: boolean) => {
    if (write && c.req.header("origin") !== options.publicOrigin) return { error: fail(c, "forbidden", 403) } as const;
    const id = await options.resolveOwner(c);
    if (!id) return { error: fail(c, "forbidden", 401) } as const;
    if (!await options.gate.isEnabled("studio_v2_messaging", id)) return { error: fail(c, "unavailable", 503) } as const;
    return { id } as const;
  };
  app.get("/api/messaging/rabbit/preferences", async (c) => {
    const found = await owner(c, false);
    if ("error" in found) return found.error;
    c.header("Cache-Control", "no-store");
    return c.json(RabbitPreferencesSchema.parse(await options.outbox.preferences(found.id)));
  });
  app.put("/api/messaging/rabbit/preferences", limit, async (c) => {
    const found = await owner(c, true);
    if ("error" in found) return found.error;
    const input = RabbitPreferencesUpdateSchema.safeParse(await json(c));
    if (!input.success) return fail(c, "invalid", 422);
    // The account-deletion guard already holds this request's transaction.
    const executor = options.db.executor as unknown as Kysely<RabbitOutboxDatabase>;
    if (await options.outbox.updatePreferences(found.id, input.data, executor) === "conflict") return fail(c, "conflict", 409);
    c.header("Cache-Control", "no-store");
    return c.json(RabbitPreferencesSchema.parse(await options.outbox.preferences(found.id, executor)));
  });
  return app;
}

/** The single background sender. Channel choice and the send itself are injected (WhatsApp, then Telegram). */
export function createRabbitNotifier(options: { outbox: RabbitOutbox; deliver(item: OutboxItem): Promise<DeliveryOutcome>; intervalMs?: number }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let stopped = false;
  let lastSweep = 0;
  async function tick(): Promise<void> {
    if (stopped || active) return active;
    active = (async () => {
      if (Date.now() - lastSweep > 60_000) { await options.outbox.sweep(); lastSweep = Date.now(); }
      for (let sent = 0; sent < 20 && !stopped; sent++) {
        const item = await options.outbox.claim();
        if (!item) break;
        let outcome: DeliveryOutcome;
        try { outcome = await options.deliver(item); }
        catch (error: unknown) {
          console.warn("[messaging] rabbit ping delivery failed", error instanceof Error ? error.name : "UnknownError");
          outcome = { status: "failed" };
        }
        await options.outbox.settle(item.id, outcome);
      }
    })().catch((error: unknown) => { console.warn("[messaging] rabbit notifier unavailable", error instanceof Error ? error.name : "UnknownError"); })
      .finally(() => { active = undefined; });
    return active;
  }
  return {
    tick,
    start() {
      if (stopped || timer) return;
      const schedule = () => { timer = setTimeout(() => { timer = undefined; void tick().finally(() => { if (!stopped) schedule(); }); }, options.intervalMs ?? 5_000); timer.unref?.(); };
      schedule();
    },
    async shutdown() { stopped = true; if (timer) clearTimeout(timer); timer = undefined; await active; },
  };
}
