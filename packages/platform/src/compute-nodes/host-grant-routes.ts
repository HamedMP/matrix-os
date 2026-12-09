import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { ComputeNodeHostRequestSchema, ComputeNodeIdSchema } from "@matrix-os/contracts/compute-nodes";
import type { PlatformDB } from "../db.js";
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from "../request-admission.js";
import { withAccountDeletionAdmission } from "../account-deletion/admission.js";
import { admitComputeRequest } from "./compute-enrollment.js";
import { approveHostRequest, nodeHostGrant, ownerHostRequest, withdrawHostRequest } from "./host-grants.js";

const collect = z.strictObject({});
const confirmation = z.strictObject({ revision: z.number().int().positive().max(2147483647), hostEpoch: z.number().int().positive().max(2147483647) });
const withdrawal = confirmation.extend({ onlyIfPending: z.literal(true).optional() });
const limit = bodyLimit({ maxSize: 4096, onError: c => c.json({ error: "too_large" }, 413) });
function decode(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch (error) { if (error instanceof SyntaxError || error instanceof TypeError) return null; throw error; }
}

export function registerHostGrantRoutes(app: Hono, deps: {
  db: PlatformDB; canIssue(): Promise<boolean>; edgeSecret?: string;
}, owner: (c: Context) => Promise<string | Response>) {
  const submissions = createBoundedRateLimiter(30);
  for (const action of ["request", "grant"] as const) {
    app.post("/api/compute-nodes/host/" + action, limit, async c => {
      if (!submissions.check(runtimeSelectionSourceKey(c, deps.edgeSecret))) return c.json({ error: "limited" }, 429);
      if (!await deps.canIssue()) return c.json({ error: "unavailable" }, 503);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const schema = action === "request" ? ComputeNodeHostRequestSchema : collect;
      if (!schema.safeParse(decode(bytes)).success) return c.json({ error: "invalid_request" }, 400);
      let result: Awaited<ReturnType<typeof nodeHostGrant>> = null;
      const verified = await admitComputeRequest(deps.db, c.req.raw, bytes, async (trx, node) => {
        result = await nodeHostGrant(trx, node, action === "request");
      });
      if ("error" in verified) return c.json(verified, 403);
      return result ? c.json(result) : c.json({ error: "denied" }, 403);
    });
  }
  const path = "/api/auth/compute-nodes/:nodeId/host";
  app.get(path, async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (!await deps.canIssue()) return c.json({ error: "unavailable" }, 503);
    const id = ComputeNodeIdSchema.safeParse(c.req.param("nodeId"));
    if (!id.success) return c.json({ error: "invalid_request" }, 400);
    const row = await ownerHostRequest(deps.db, who, id.data);
    return row ? c.json(row) : c.json({ error: "not_found" }, 404);
  });
  app.on(["POST", "DELETE"], path, limit, async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (c.req.method === "POST" && !await deps.canIssue()) return c.json({ error: "unavailable" }, 503);
    const id = ComputeNodeIdSchema.safeParse(c.req.param("nodeId"));
    const raw = decode(new Uint8Array(await c.req.arrayBuffer()));
    if (!id.success) return c.json({ error: "invalid_request" }, 400);
    if (c.req.method === "DELETE") {
      const body = withdrawal.safeParse(raw);
      if (!body.success) return c.json({ error: "invalid_request" }, 400);
      const removed = await withdrawHostRequest(deps.db, who, id.data, body.data.revision, body.data.hostEpoch, body.data.onlyIfPending === true);
      return removed ? c.json({ status: "withdrawn" }) : c.json({ error: "not_found" }, 404);
    }
    const body = confirmation.safeParse(raw);
    if (!body.success) return c.json({ error: "invalid_request" }, 400);
    const result = await withAccountDeletionAdmission(deps.db, who, trx =>
      approveHostRequest(trx, who, id.data, body.data.revision, body.data.hostEpoch));
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });
}
