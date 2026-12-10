import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RabbitConnectionStatusSchema, RabbitLinkStartRequestSchema, RabbitLinkStartSchema, RabbitUnlinkQuerySchema, type MessagingErrorCode, type RabbitConnectionStatus } from "@matrix-os/contracts";
import type { MessagingFeatureGate } from "./feature-gate.js";
import type { MessagingAnalytics } from "./analytics.js";
import { MatrixCodeLinkError, maskNumber, type WhatsAppMatrixCodeLinks } from "../whatsapp/matrix-code-link.js";

export interface RabbitLinkRouteOptions {
  resolveOwner(c: Context): Promise<string | null>;
  gate: MessagingFeatureGate;
  /** Exact Origin required on writes. */
  publicOrigin: string;
  whatsapp?: {
    codes: WhatsAppMatrixCodeLinks;
    hasUndeliveredApproval(owner: string, connectionId: string): Promise<boolean | null>;
    getConnection(owner: string): Promise<{ id: string; sender: string } | null>;
    disconnect(owner: string, connectionId: string): Promise<boolean>;
    /** The Matrix WhatsApp business number, digits only; null hides the wa.me link. */
    businessNumber: string | null;
  };
  now?: () => Date;
  analytics?: MessagingAnalytics;
}

function fail(c: Context, error: MessagingErrorCode, status: 401 | 403 | 409 | 413 | 422 | 429 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

/**
 * Spec 2795 C1 (R-W1-R-W3, Figma 41.1): owner-facing WhatsApp link status, Matrix-code link
 * start and unlink. Clerk owner session; exact Origin and 16 KiB bodyLimit on writes (DELETE too);
 * The kill switch pauses enrollment. Linked status and owner revocation remain available.
 */
export function createRabbitLinkRoutes(options: RabbitLinkRouteOptions): Hono<{ Variables: { rabbitOwner: string } }> {
  const app = new Hono<{ Variables: { rabbitOwner: string } }>();
  const now = options.now ?? (() => new Date());
  const enabled = () => options.gate.isEnabled("messaging_whatsapp_rabbit", "platform:whatsapp");
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => fail(c, "invalid", 413) });
  app.use("/api/messaging/rabbit/whatsapp", limit);
  app.use("/api/messaging/rabbit/whatsapp/*", limit);
  const guard = async (c: Context<{ Variables: { rabbitOwner: string } }>, next: () => Promise<void>) => {
    if (c.req.method !== "GET" && c.req.header("origin") !== options.publicOrigin) return fail(c, "forbidden", 403);
    const owner = await options.resolveOwner(c);
    if (!owner) return fail(c, "forbidden", 401);
    if (!options.whatsapp) return fail(c, "misconfigured", 503);
    c.set("rabbitOwner", owner);
    await next();
  };
  app.use("/api/messaging/rabbit/whatsapp", guard);
  app.use("/api/messaging/rabbit/whatsapp/*", guard);

  app.get("/api/messaging/rabbit/whatsapp", async (c) => {
    const owner = c.get("rabbitOwner");
    const whatsapp = options.whatsapp!;
    const include = c.req.query("include");
    if (include !== undefined && include !== "approval-delivery") return fail(c, "invalid", 422);
    const connection = await whatsapp.getConnection(owner);
    if (!connection && !await enabled()) return fail(c, "unavailable", 503);
    const pending = connection ? null : await whatsapp.codes.pending(owner);
    const status: RabbitConnectionStatus = {
      channel: "whatsapp",
      ...(include && connection ? { approvalNoticeUndelivered: await whatsapp.hasUndeliveredApproval(owner, connection.id) } : {}),
      state: connection ? "linked" : pending ? "linking" : "not_linked",
      maskedHandle: connection ? maskNumber(connection.sender) : pending?.maskedNumber ?? null,
      connectionId: connection?.id ?? null,
      expiresAt: pending ? new Date(pending.expiresAt).toISOString() : null,
      region: "eea_only",
      pendingLinkId: null,
      checkedAt: now().toISOString(),
    };
    c.header("Cache-Control", "no-store");
    return c.json(RabbitConnectionStatusSchema.parse(status));
  });

  app.post("/api/messaging/rabbit/whatsapp/link", async (c) => {
    if (!await enabled()) return fail(c, "unavailable", 503);
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      return fail(c, "invalid", 422);
    }
    const input = RabbitLinkStartRequestSchema.safeParse(body);
    if (!input.success) return fail(c, "invalid", 422);
    const whatsapp = options.whatsapp!;
    try {
      const started = await whatsapp.codes.start(c.get("rabbitOwner"), input.data.phone);
      const deepLink = whatsapp.businessNumber ? `https://wa.me/${whatsapp.businessNumber}?text=${encodeURIComponent(started.code)}` : null;
      c.header("Cache-Control", "no-store");
      return c.json(RabbitLinkStartSchema.parse({ channel: "whatsapp", code: started.code, expiresAt: new Date(started.expiresAt).toISOString(), deepLink }));
    } catch (error: unknown) {
      if (error instanceof MatrixCodeLinkError) {
        // Non-EEA numbers are refused at linking (R-W2); the UI points to Telegram.
        if (error.code === "not_eligible") return fail(c, "forbidden", 403);
        if (error.code === "already_linked") return fail(c, "conflict", 409);
        if (error.code === "capacity") return fail(c, "rate_limited", 429);
        return fail(c, "invalid", 422);
      }
      console.warn("[messaging] WhatsApp link start failed", error instanceof Error ? error.name : "UnknownError");
      return fail(c, "unavailable", 503);
    }
  });

  app.delete("/api/messaging/rabbit/whatsapp/connection", async (c) => {
    const input = RabbitUnlinkQuerySchema.safeParse(c.req.query());
    if (!input.success) return fail(c, "invalid", 422);
    try {
      if (!await options.whatsapp!.disconnect(c.get("rabbitOwner"), input.data.connectionId)) return fail(c, "conflict", 409);
      options.analytics?.capture(c.get("rabbitOwner"), { event: "messaging_rabbit_unlinked", channel: "whatsapp" });
      return c.body(null, 204);
    } catch (error: unknown) {
      console.warn("[messaging] WhatsApp unlink failed", error instanceof Error ? error.name : "UnknownError");
      return fail(c, "unavailable", 503);
    }
  });
  return app;
}
