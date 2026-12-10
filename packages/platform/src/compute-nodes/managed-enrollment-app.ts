import type { VerifyComputeTransport } from "./transport-readiness.js";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { buildComputeNodeInstallCommand, isComputeEnrollmentOrigin, ComputeNodeEnrollPollRequestSchema, ComputeNodeIdSchema } from "@matrix-os/contracts/compute-nodes";
import { sql } from "kysely";
import type { PlatformDB } from "../db.js";
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from "../request-admission.js";
import { AccountDeletionAdmissionError } from "../account-deletion/admission.js";
import type { HeadscaleController } from "./headscale-controller.js";
import { createComputeNetworkRoutes } from "./network-routes.js";
import { createComputeHeartbeatRoutes } from "./heartbeat.js";
import { listOwnerComputeNodes, readOwnerComputeReadiness } from "./owner-readiness.js";
import { approveComputeEnrollment, denyComputeEnrollment, pendingComputeEnrollment, pollComputeEnrollment, revokeComputeNode,
  startComputeEnrollment, startSchema, userCodeSchema, verifyComputeRequest } from "./compute-enrollment.js";
import { registerHostGrantRoutes } from "./host-grant-routes.js";
import { connectPageResponse } from "../owned-machines/connect-page-response.js";
import { issueWizardPairCode, WizardPairCodeRequestSchema } from "./wizard-pair-codes.js";
import { registerStudioComputeProjections } from "./studio-projections.js";

const lookup = z.strictObject({ userCode: userCodeSchema });
const approve = lookup.extend({ networkMode: z.literal("matrix_headscale").optional() });
const confirm = z.strictObject({ confirmName: z.string().min(1).max(64) });
const limit = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.json({ error: "too_large" }, 413) });
async function json(c: Context) {
  try { return await c.req.json(); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

function coarsePrefix(source: string) {
  const address = source.slice(source.indexOf(":") + 1);
  if (isIP(address) === 4) return address.split(".").slice(0, 3).join(".") + ".0/24";
  if (isIP(address) !== 6) return null;
  // URL serializes all IPv6 spellings canonically before expansion.
  const normal = new URL("http://[" + address + "]").hostname.slice(1, -1);
  const [left, right] = normal.split("::");
  const start = left ? left.split(":") : [], end = right ? right.split(":") : [];
  return [...start, ...Array(8 - start.length - end.length).fill("0"), ...end].slice(0,3).join(":") + "::/48";
}

export function createManagedEnrollmentApp(deps: {
  db: PlatformDB; managed?: { controller: HeadscaleController; loginServer: string }; publicOrigin: string;
  /** Resolved by the host from a verified human Web session or trusted Desktop bearer. */
  humanOwner(request: Request): Promise<string | null>;
  canIssue(): Promise<boolean>; edgeSecret?: string;
  /** Published SHA-256 of the matrix-node installer (WS-2 release); Studio's command needs it. */
  verifyTransport?: VerifyComputeTransport;
  installerSha256?: string;
  publishableKey?: string;
  allowHttpLoopback?: boolean;
}) {
  const app = new Hono();
  if (!isComputeEnrollmentOrigin(deps.publicOrigin, deps.allowHttpLoopback)) throw new Error("Invalid enrollment origin");
  const startLimit = createBoundedRateLimiter(10);
  const pollLimit = createBoundedRateLimiter(30);
  const mutationLimit = createBoundedRateLimiter(30);
  const privateResponse: MiddlewareHandler = async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Referrer-Policy", "no-referrer");
    await next();
  };
  app.use("/api/compute-nodes/*", privateResponse);
  app.use("/api/auth/compute-enrollments/*", privateResponse);
  app.use("/api/auth/compute-nodes/*", privateResponse);
  app.onError((error,c) => error instanceof AccountDeletionAdmissionError
    ? c.json({error:"denied"},403) : c.json({error:"unavailable"},503));
  const owner = async (c: Context) => {
    const identity = await deps.humanOwner(c.req.raw);
    if (!identity) return c.json({error:"unauthorized"},401);
    if (!mutationLimit.check(identity)) return c.json({error:"limited"},429);
    return identity;
  };
  app.use("/api/auth/compute-nodes", privateResponse);
  app.get("/api/auth/compute-nodes", async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (!await deps.canIssue()) return c.json({ error: "unavailable" }, 503);
    return c.json(await listOwnerComputeNodes(deps.db, who));
  });
  app.get("/api/auth/compute-nodes/:nodeId/readiness", async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (!await deps.canIssue()) return c.json({ error: "unavailable" }, 503);
    const id = ComputeNodeIdSchema.safeParse(c.req.param("nodeId"));
    if (!id.success) return c.json({ error: "invalid_request" }, 400);
    const result = await readOwnerComputeReadiness(deps.db, who, id.data, deps.verifyTransport);
    return result ? c.json(result) : c.json({ error: "not_found" }, 404);
  });
  app.post("/api/compute-nodes/enroll/start", limit(8192), async c => {
    const source = runtimeSelectionSourceKey(c, deps.edgeSecret);
    if (!startLimit.check(source)) return c.json({error:"limited"},429);
    if (!(await deps.canIssue())) return c.json({error:"unavailable"},503);
    const request = startSchema.safeParse(await json(c));
    if (!request.success) return c.json({error:"invalid_request"},400);
    if (request.data.networkMode && !deps.managed) return c.json({ error: "unavailable" }, 503);
    const result = await startComputeEnrollment(deps.db, request.data, coarsePrefix(source), deps.publicOrigin);
    return result ? c.json(result) : c.json({error:"invalid_request"},400);
  });
  app.post("/api/compute-nodes/enroll/poll", limit(4096), async c => {
    if (!pollLimit.check(runtimeSelectionSourceKey(c, deps.edgeSecret))) return c.json({status:"slow_down"},429);
    const input = ComputeNodeEnrollPollRequestSchema.safeParse(await json(c));
    return input.success ? c.json(await pollComputeEnrollment(deps.db, input.data.deviceCode, deps.managed?.loginServer)) : c.json({error:"invalid_request"},400);
  });
  app.post("/api/auth/compute-enrollments/lookup", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    const request = lookup.safeParse(await json(c));
    if (!request.success) return c.json({error:"invalid_request"},400);
    const row = await pendingComputeEnrollment(deps.db,request.data.userCode,who);
    if (!row) return c.json({error:"not_found"},404);
    const host = row.host_meta;
    const offerManaged = row.managed_network || (row.transport === "tailscale" && !!deps.managed);
    return c.json({ userCode: request.data.userCode, hostname: host.hostname.slice(0,64), os: host.os, arch: host.arch,
      ...(host.cpus !== undefined && { cpus: host.cpus }), ramGb: host.ramBytes / 2**30, diskFreeGb: host.diskFreeBytes / 2**30, nonRoot: host.uid !== 0,
      footprint: "lightweight", transport: row.transport, ...(offerManaged ? {networkMode: "matrix_headscale"} : {}),
      fingerprint: "SHA256:" + createHash("sha256").update(Buffer.from(row.public_key,"base64url")).digest("base64").replace(/=+$/,""),
      requesterPrefix: row.requester_prefix ?? "Unavailable",requestedAt: row.requested_at.toISOString(),expiresAt: row.expires_at.toISOString() });
  });
  app.post("/api/auth/compute-enrollments/approve", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (!(await deps.canIssue())) return c.json({error:"unavailable"},503);
    const input = approve.safeParse(await json(c));
    if (!input.success) return c.json({error:"invalid_request"},400);
    if (input.data.networkMode && !deps.managed) return c.json({ error: "unavailable" }, 503);
    const result = await approveComputeEnrollment(deps.db, who, input.data.userCode, !!input.data.networkMode);
    if (result === "approved") return c.json({status: result});
    return c.json({error: result}, result === "not_found" ? 404 : 409);
  });
  app.post("/api/auth/compute-enrollments/deny", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    const input = lookup.safeParse(await json(c));
    if (!input.success) return c.json({error:"invalid_request"},400);
    return await denyComputeEnrollment(deps.db, who, input.data.userCode) ? c.json({status:"denied"}) : c.json({error:"not_found"},404);
  });
  // "Add a computer" wizard (spec 2798 §3.3): an owner-bound, single-use, 15-minute code. Owner from the session only.
  app.post("/api/auth/compute-enrollments/pair-codes", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    if (!(await deps.canIssue())) return c.json({error:"unavailable"},503);
    const input = WizardPairCodeRequestSchema.safeParse(await json(c));
    if (!input.success) return c.json({error:"invalid_request"},400);
    const issued = await issueWizardPairCode(deps.db, who, input.data);
    return issued === "capacity" ? c.json({error:"limited"},429) : c.json(issued);
  });
  // Studio's "Add a computer" (Figma 87.1), negotiated: the same owner-bound code as /pair-codes, with
  // the one-line command pointed at this platform and the installer checksum the command fetches.
  app.post("/api/auth/compute-enrollments/studio/install-command", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    const sha256 = deps.installerSha256?.trim().toLowerCase();
    if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || !(await deps.canIssue())) return c.json({error:"unavailable"},503);
    const input = WizardPairCodeRequestSchema.safeParse(await json(c));
    if (!input.success) return c.json({error:"invalid_request"},400);
    const issued = await issueWizardPairCode(deps.db, who, input.data);
    if (issued === "capacity") return c.json({error:"limited"},429);
    return c.json({ command: buildComputeNodeInstallCommand(issued.userCode, input.data, deps.publicOrigin, { allowHttpLoopback: deps.allowHttpLoopback }), sha256, ...issued });
  });
  registerStudioComputeProjections(app, { db: deps.db, owner, verifyTransport: deps.verifyTransport, managedNetworkAvailable: Boolean(deps.managed) });
  app.delete("/api/auth/compute-nodes/:nodeId", limit(4096), async c => {
    const who = await owner(c);
    if (typeof who !== "string") return who;
    const id = ComputeNodeIdSchema.safeParse(c.req.param("nodeId"));
    const input = confirm.safeParse(await json(c));
    if (!id.success || !input.success) return c.json({error:"invalid_request"},400);
    return await revokeComputeNode(deps.db,id.data,who,input.data.confirmName)
      ? c.json({status:"revoked",networkCleanup:"pending"},202) : c.json({error:"not_found"},404);
  });
  app.delete("/api/compute-nodes/self", limit(4096), async c => {
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.length) return c.json({error:"invalid_request"},400);
    const signed = await verifyComputeRequest(deps.db,c.req.raw,body);
    if (!signed) return c.json({error:"denied"},403);
    return await revokeComputeNode(deps.db,signed.nodeId,signed.owner,signed.displayName)
      ? c.json({status:"revoked"},200) : c.json({error:"denied"},403);
  });
  registerHostGrantRoutes(app, deps, owner);
  app.get("/connect", async (c, next) => {
    if (c.req.query("host") !== "1" || !c.req.query("node")) return next();
    const id = ComputeNodeIdSchema.safeParse(c.req.query("node"));
    if (!id.success) return c.text("Invalid computer", 400);
    return connectPageResponse(c, { code: "", hostSetup: true, hostRequestNodeId: id.data, publishableKey: deps.publishableKey ?? null });
  });
  app.route("/", createComputeHeartbeatRoutes(deps.db, deps.canIssue));
  if (deps.managed) app.route("/", createComputeNetworkRoutes({
    ...deps, ...deps.managed, verifySignedRequest: (req,body) => verifyComputeRequest(deps.db,req,body),
  }));
  return app;
}
