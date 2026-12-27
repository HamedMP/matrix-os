import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { ZoomIdentifier, zoomSubjectFor } from "./oauth.js";

const verdict = z.discriminatedUnion("event", [
  z.object({ event: z.literal("endpoint.url_validation"), payload: z.object({ plainToken: z.string().min(1).max(256) }) }),
  z.object({ event: z.literal("app_deauthorized"), payload: z.object({ account_id: ZoomIdentifier,
    user_id: ZoomIdentifier, client_id: z.string().min(1).max(512), deauthorization_time: z.iso.datetime({ offset: true }) }) }),
]);
// Zoom can retry failed notifications. Bound signed delivery headers while
// ordering grant deletion by the original uninstallation time in the body.
const deliveryWindow = 2 * 60 * 60_000;

export function createZoomDeauthorizationRoutes(options: {
  clientId: string; webhookSecret: string; revoke(subject: string, deauthorizedAt: Date): Promise<void>;
}): Hono {
  const app = new Hono();
  app.post("/webhook/zoom/deauthorized", bodyLimit({ maxSize: 4096 }), async c => {
    c.header("Cache-Control", "no-store");
    const timestamp = c.req.header("x-zm-request-timestamp") ?? "";
    const signature = c.req.header("x-zm-signature") ?? "";
    const now = Date.now();
    if (!/^\d{10}$/.test(timestamp) || !/^v0=[0-9a-f]{64}$/.test(signature)
      || now - Number(timestamp) * 1000 > deliveryWindow || Number(timestamp) * 1000 - now > 60_000) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const raw = Buffer.from(await c.req.arrayBuffer());
    const digest = createHmac("sha256", options.webhookSecret).update(`v0:${timestamp}:`).update(raw).digest();
    if (!timingSafeEqual(digest, Buffer.from(signature.slice(3), "hex"))) return c.json({ error: "Unauthorized" }, 401);
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); }
    catch (error: unknown) {
      console.warn("[zoom-connect] Invalid webhook body", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Invalid request" }, 400);
    }
    const parsed = verdict.safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
    if (parsed.data.event === "endpoint.url_validation") {
      const { plainToken } = parsed.data.payload;
      return c.json({ plainToken, encryptedToken: createHmac("sha256", options.webhookSecret).update(plainToken).digest("hex") });
    }
    const { account_id, user_id, client_id, deauthorization_time } = parsed.data.payload;
    if (client_id !== options.clientId) return c.json({ error: "Forbidden" }, 403);
    const deauthorizedAt = new Date(deauthorization_time);
    if (deauthorizedAt.getTime() > now + 60_000) return c.json({ error: "Invalid request" }, 400);
    try {
      await options.revoke(zoomSubjectFor(account_id, user_id), deauthorizedAt);
      return c.body(null, 200);
    } catch (error: unknown) {
      console.warn("[zoom-connect] Deauthorization cleanup failed", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Integration unavailable" }, 503);
    }
  });
  return app;
}
