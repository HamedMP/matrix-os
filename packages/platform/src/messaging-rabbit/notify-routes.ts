import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { MessagingNotifyRequestSchema, RabbitPreferencesSchema, RabbitPreferencesUpdateSchema, type MessagingErrorCode } from "@matrix-os/contracts";
import type { MessagingFeatureGate } from "./feature-gate.js";
import type { DeliveryOutcome, OutboxItem, RabbitOutbox } from "./outbox.js";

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

/**
 * Spec 2795 C4 (R-W6). `POST /internal/messaging/notify`: the owner computer (WS-4 inbox items, WS-6
 * `rabbit.needs_you`, routines) asks the rabbit to message first. The owner comes from the machine's
 * credentials, never from the body. `GET/PUT /api/messaging/rabbit/preferences`: the owner's voice,
 * message-first and quiet-hours settings (Clerk owner; exact Origin on writes; revision-checked).
 */
export function createNotifyRoutes(options: {
  outbox: RabbitOutbox; gate: MessagingFeatureGate; publicOrigin: string;
  authenticateMachine(c: Context): Promise<{ ownerId: string } | null>;
  resolveOwner(c: Context): Promise<string | null>;
}): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });

  app.post("/internal/messaging/notify", limit, async (c) => {
    const machine = await options.authenticateMachine(c);
    if (!machine) return fail(c, "forbidden", 401);
    if (!await options.gate.isEnabled("studio_v2_messaging", machine.ownerId)) return fail(c, "unavailable", 503);
    const input = MessagingNotifyRequestSchema.safeParse(await json(c));
    if (!input.success) return fail(c, "invalid", 422);
    c.header("Cache-Control", "no-store");
    return c.json({ status: await options.outbox.enqueue(machine.ownerId, input.data) });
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
    if (await options.outbox.updatePreferences(found.id, input.data) === "conflict") return fail(c, "conflict", 409);
    c.header("Cache-Control", "no-store");
    return c.json(RabbitPreferencesSchema.parse(await options.outbox.preferences(found.id)));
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
