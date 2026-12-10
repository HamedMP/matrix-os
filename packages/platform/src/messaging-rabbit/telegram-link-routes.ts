import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RabbitConnectionStatusSchema, RabbitLinkStartSchema, RabbitUnlinkQuerySchema, TelegramLinkConfirmParamSchema, type MessagingErrorCode } from "@matrix-os/contracts";
import type { MessagingFeatureGate } from "./feature-gate.js";
import type { MessagingAnalytics } from "./analytics.js";
import { TelegramRepositoryError, type TelegramRepository } from "../telegram/repository.js";

type Vars = { Variables: { rabbitOwner: string } };
function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 409 | 413 | 422 | 429 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

/**
 * Spec 2795 C2 (R-T2, Figma 41.4): Telegram link status, start (`t.me/<bot>?start=<code>`, 10 min),
 * owner confirm ("Link @handle?") and unlink. Clerk owner; exact Origin and bodyLimit on writes;
 * The kill switch pauses enrollment. Linked status and owner revocation remain available.
 */
export function createTelegramLinkRoutes(options: {
  resolveOwner(c: Context): Promise<string | null>;
  gate: MessagingFeatureGate;
  publicOrigin: string;
  telegram?: { repository: TelegramRepository; botUsername: string };
  now?: () => Date;
  analytics?: MessagingAnalytics;
}): Hono<Vars> {
  const app = new Hono<Vars>();
  const now = options.now ?? (() => new Date());
  const enabled = () => options.gate.isEnabled("messaging_telegram_rabbit", "platform:telegram");
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });
  const guard = async (c: Context<Vars>, next: () => Promise<void>) => {
    if (c.req.method !== "GET" && c.req.header("origin") !== options.publicOrigin) return fail(c, "forbidden", 403);
    const owner = await options.resolveOwner(c);
    if (!owner) return fail(c, "forbidden", 401);
    if (!options.telegram) return fail(c, "misconfigured", 503);
    c.set("rabbitOwner", owner);
    await next();
  };
  for (const path of ["/api/messaging/rabbit/telegram", "/api/messaging/rabbit/telegram/*"]) { app.use(path, limit); app.use(path, guard); }

  app.get("/api/messaging/rabbit/telegram", async (c) => {
    const owner = c.get("rabbitOwner");
    const { repository } = options.telegram!;
    const include = c.req.query("include");
    if (include !== undefined && include !== "approval-delivery") return fail(c, "invalid", 422);
    const connection = await repository.getConnection(owner);
    if (!connection && !await enabled()) return fail(c, "unavailable", 503);
    const pending = connection ? null : await repository.pending(owner);
    c.header("Cache-Control", "no-store");
    return c.json(RabbitConnectionStatusSchema.parse({
      channel: "telegram",
      ...(include && connection ? { approvalNoticeUndelivered: await repository.hasUndeliveredApproval(owner, connection.id) } : {}),
      state: connection ? "linked" : pending?.state === "bound" ? "confirm" : pending ? "linking" : "not_linked",
      maskedHandle: connection ? (connection.username ? `@${connection.username}` : "your Telegram") : pending?.username ? `@${pending.username}` : null,
      connectionId: connection?.id ?? null,
      expiresAt: pending ? new Date(pending.expiresAt).toISOString() : null,
      pendingLinkId: pending?.state === "bound" ? pending.linkId : null,
      region: "everywhere",
      checkedAt: now().toISOString(),
    }));
  });

  app.post("/api/messaging/rabbit/telegram/link", async (c) => {
    if (!await enabled()) return fail(c, "unavailable", 503);
    const { repository, botUsername } = options.telegram!;
    try {
      const started = await repository.startLink(c.get("rabbitOwner"));
      c.header("Cache-Control", "no-store");
      return c.json(RabbitLinkStartSchema.parse({ channel: "telegram", code: started.code, expiresAt: new Date(started.expiresAt).toISOString(),
        deepLink: `https://t.me/${botUsername}?start=${started.code}` }));
    } catch (error: unknown) { return failure(c, error); }
  });

  app.post("/api/messaging/rabbit/telegram/link/:linkId/confirm", async (c) => {
    if (!await enabled()) return fail(c, "unavailable", 503);
    const params = TelegramLinkConfirmParamSchema.safeParse(c.req.param());
    if (!params.success) return fail(c, "invalid", 422);
    try {
      const connection = await options.telegram!.repository.confirm(c.get("rabbitOwner"), params.data.linkId);
      options.analytics?.capture(c.get("rabbitOwner"), { event: "messaging_rabbit_linked", channel: "telegram", method: "deep_link" });
      c.header("Cache-Control", "no-store");
      return c.json({ linked: true, handle: connection.username ? `@${connection.username}` : null });
    } catch (error: unknown) { return failure(c, error); }
  });

  app.delete("/api/messaging/rabbit/telegram/connection", async (c) => {
    const input = RabbitUnlinkQuerySchema.safeParse(c.req.query());
    if (!input.success) return fail(c, "invalid", 422);
    try {
      if (!await options.telegram!.repository.disconnect({ owner: c.get("rabbitOwner"), connectionId: input.data.connectionId })) return fail(c, "conflict", 409);
      options.analytics?.capture(c.get("rabbitOwner"), { event: "messaging_rabbit_unlinked", channel: "telegram" });
      return c.body(null, 204);
    }
    catch (error: unknown) { return failure(c, error); }
  });
  return app;
}

function failure(c: Context, error: unknown) {
  if (error instanceof TelegramRepositoryError) {
    if (error.code === "already_linked") return fail(c, "conflict", 409);
    if (error.code === "capacity") return fail(c, "rate_limited", 429);
    return fail(c, "invalid", 422);
  }
  console.warn("[messaging] Telegram link request failed", error instanceof Error ? error.name : "UnknownError");
  return fail(c, "unavailable", 503);
}
