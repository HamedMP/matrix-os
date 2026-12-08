import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppIdentitySchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { gmailAppActionAllowed } from "../google-data/runtime/app-collection.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { appCapabilityActionAllowed, readAppCapabilityAccess, type AppCapabilityAccess } from "./policy.js";

export const GMAIL_APP_GRANT_PATH = "/api/internal/gmail-app-grant";

const GrantCheck = z.strictObject({
  ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  appId: AppIdentitySchema,
  action: z.string().max(100).refine(gmailAppActionAllowed),
  issuedAt: z.number().int().nonnegative(),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
});

export function nativeGmailAppActionAllowed(access: AppCapabilityAccess | null, action: string): boolean {
  return Boolean(access && (access.kind === "trusted-default" || access.firstParty)
    && gmailAppActionAllowed(action) && appCapabilityActionAllowed(access, "gmail", action));
}

/** Machine bearer and a grant-specific proof. The platform asks the runtime that signed the call
 * whether this exact first-party owner/app/action grant is still active. */
export function createGmailAppGrantRoutes(options: {
  homePath: string;
  ownerIds: readonly string[];
  machineToken?: string;
}): Hono {
  const routes = new Hono();
  routes.post(GMAIL_APP_GRANT_PATH, bodyLimit({ maxSize: 1024 }), async c => {
    c.header("Cache-Control", "no-store");
    const bearer = c.req.header("authorization");
    if (!options.machineToken || !timingSafeStringEquals(bearer, `Bearer ${options.machineToken}`)) {
      return c.body(null, 401);
    }
    try {
      const request = GrantCheck.safeParse(await c.req.json());
      if (!request.success) return c.body(null, 400);
      const { ownerId, appId, action, issuedAt, proof } = request.data;
      const now = Date.now();
      const expected = createHmac("sha256", options.machineToken).update(JSON.stringify([
        "matrix-gmail-app-grant:v1", ownerId, appId, action, issuedAt,
      ])).digest("hex");
      if (issuedAt < now - 30_000 || issuedAt > now + 5_000 || !timingSafeStringEquals(proof, expected)) return c.body(null, 401);
      if (!options.ownerIds.includes(ownerId)) return c.body(null, 403);
      const access = await readAppCapabilityAccess(options.homePath, appId);
      return c.body(null, nativeGmailAppActionAllowed(access, action) ? 204 : 403);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.body(null, 400);
      if (error instanceof Error && error.name === "BodyLimitError") return c.body(null, 413);
      console.warn("[app-capabilities] Gmail grant check failed", error instanceof Error ? error.name : "UnknownError");
      return c.body(null, 503);
    }
  });
  return routes;
}
