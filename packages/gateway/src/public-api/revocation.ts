import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { API_TOKEN_ID_PATTERN } from "@matrix-os/contracts/public-api";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { markApiTokenRevoked } from "./token-auth.js";

export const REVOCATION_PATH = "/api/internal/api-tokens/revoked";
const RevokedBodySchema = z.strictObject({ tokenIds: z.array(z.string().regex(API_TOKEN_ID_PATTERN)).min(1).max(100) });

/**
 * Platform → gateway push (spec 2773 K4): tokens revoked on the platform stop
 * working here at once instead of when their 5-minute JWT ends. Only the
 * platform's machine token reaches it.
 */
export function createRevocationRoutes(options: { machineToken: () => string | undefined; onRevoked?: (tokenIds: string[]) => void }): Hono {
  const routes = new Hono();
  routes.post("/", bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "Too large" }, 413) }), async (c) => {
    c.header("Cache-Control", "no-store");
    const expected = options.machineToken();
    const bearer = c.req.header("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? null;
    if (!expected) return c.json({ error: "Unavailable" }, 503);
    if (!timingSafeStringEquals(bearer, expected)) return c.json({ error: "Unauthorized" }, 401);
    let raw: unknown;
    try { raw = await c.req.json(); }
    catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") return c.json({ error: "Too large" }, 413);
      return c.json({ error: "Invalid request" }, 400);
    }
    const parsed = RevokedBodySchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
    for (const id of parsed.data.tokenIds) markApiTokenRevoked(id);
    options.onRevoked?.(parsed.data.tokenIds);
    return c.json({ ok: true });
  });
  return routes;
}
