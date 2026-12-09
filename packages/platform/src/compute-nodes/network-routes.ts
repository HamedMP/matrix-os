import { ComputeNodeTailscaleLoginServerSchema } from "@matrix-os/contracts/compute-nodes";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import type { PlatformDB } from "../db.js";
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from "../request-admission.js";
import { HeadscaleController } from "./headscale-controller.js";
import { bindProviderUser, claimNetworkKey, finishNetworkKey, type ApprovedNetworkBinding } from "./network-grants.js";

export const networkKeyPath = "/api/compute-nodes/network/key";
const emptyRequest = z.strictObject({});

export function createComputeNetworkRoutes(deps: {
  db: PlatformDB;
  controller: HeadscaleController;
  loginServer: string;
  verifySignedRequest(request: Request, body: Uint8Array): Promise<ApprovedNetworkBinding | null>;
  canIssue(): Promise<boolean>;
  edgeSecret?: string;
  now?: () => Date;
}) {
  const url = URL.canParse(deps.loginServer) ? new URL(deps.loginServer) : null;
  if (!ComputeNodeTailscaleLoginServerSchema.safeParse(deps.loginServer).success || !url || url.origin !== deps.loginServer) throw new Error("Invalid network configuration");
  const routes = new Hono();
  const source = createBoundedRateLimiter(10);
  const now = deps.now ?? (() => new Date());
  routes.use(networkKeyPath, async (c, next) => {
    c.header("Cache-Control", "no-store, private");
    c.header("Referrer-Policy", "no-referrer");
    if (!source.check(runtimeSelectionSourceKey(c, deps.edgeSecret))) return c.json({ error: "limited" }, 429);
    await next();
  });
  routes.post(networkKeyPath, bodyLimit({ maxSize: 4096, onError: c => c.json({ error: "too_large" }, 413) }), async c => {
    const body = new Uint8Array(await c.req.arrayBuffer());
    try {
      if (!emptyRequest.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))).success) {
        return c.json({ error: "invalid_request" }, 400);
      }
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    try {
      if (!(await deps.canIssue())) return c.json({ error: "unavailable" }, 503);
      const binding = await deps.verifySignedRequest(c.req.raw, body);
      if (!binding) return c.json({ error: "denied" }, 403);
      let claim = await claimNetworkKey(deps.db, binding, now());
      if (claim.status === "verify" && await deps.controller.expiredUnused(claim.userId, claim.keyId)) {
        claim = await claimNetworkKey(deps.db, binding, now(), claim.attempt);
      }
      if (claim.status === "denied") return c.json({ error: "denied" }, 403);
      if (claim.status !== "claimed") return c.json({ error: "limited" }, 429);
      const user = claim.userId ? { id: claim.userId } : await deps.controller.ensureUser(claim.namespaceName);
      await bindProviderUser(deps.db, binding.owner, user.id);
      const result = await deps.controller.issue(user.id, claim.expiresAt.toISOString());
      if (!(await finishNetworkKey(deps.db, claim.attemptId, user.id, result.keyId, now()))) {
        return c.json({ error: "denied" }, 403);
      }
      return c.json({ loginServer: deps.loginServer, authKey: result.authKey, expiresAt: result.expiresAt });
    } catch (error) {
      // Emit only the failure category. Provider diagnostics may echo a credential.
      console.warn("[compute-network] issuance unavailable", error instanceof Error ? "error" : "failure");
      return c.json({ error: "unavailable" }, 503);
    }
  });
  return routes;
}
