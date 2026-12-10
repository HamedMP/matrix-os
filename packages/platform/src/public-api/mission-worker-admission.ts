import { createHmac } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod/v4";
import { appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";
import { API_TOKEN_ID_PATTERN, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { MissionGoalWorkersQuerySchema, type MissionGoalWorkersQuery } from "@matrix-os/contracts/mission-goal-workers";
import { MISSION_WORKER_SOURCE_HEADER, MISSION_WORKER_TTL_SECONDS } from "@matrix-os/contracts/mission-worker-grant";
import type { AppDomainIdentity } from "../session-routing-identity.js";

const audience = "matrix-mission-worker-broker";
const operation = z.enum(["agents.goals.list", "agents.goals.get"]);
const claimsSchema = z.strictObject({
  aud: z.literal(audience), sub: z.string().min(1).max(256), exp: z.number().int(), iat: z.number().int(),
  slot: MatrixComputerRuntimeSlotSchema, machineId: z.string().min(1).max(256), operation,
  goalId: z.string().min(1).max(128).nullable(),
  caller: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("owner") }),
    z.strictObject({ kind: z.literal("token"), tokenId: z.string().regex(API_TOKEN_ID_PATTERN),
      slots: z.array(MatrixComputerRuntimeSlotSchema).max(50).nullable() }),
  ]),
});
const key = (secret: string) => createHmac("sha256", secret).update("matrix-mission-worker\0source-ticket\0v1").digest();

/** Called after session routing admits this owner on this source machine. Only the broker redeems it. */
export async function attachMissionWorkerAdmission(headers: Headers, method: string, path: string, body: Blob | undefined,
  identity: AppDomainIdentity, machine: { clerkUserId: string; runtimeSlot: string; machineId: string },
  secret: string, token?: ApiAccessClaims, now = Math.floor(Date.now() / 1000)) {
  if (!secret || method !== "POST" || !path.startsWith("/api/v1/agents.goals.") || !body || body.size > 16384
    || identity.source !== "auth" || identity.userId !== machine.clerkUserId) return;
  const op = operation.safeParse(path.slice("/api/v1/".length));
  if (!op.success) return;
  if (token && (token.sub !== identity.userId || !token.exp || (token.cmp && !token.cmp.includes(machine.runtimeSlot))
    || !["agents.read", "computers.read"].every(scope => appOsScopeSatisfied(token.scp as AppOsScope[], scope as AppOsScope)))) return;
  let goalId: string | null = null;
  if (op.data === "agents.goals.get") {
    let input;
    try { input = JSON.parse(await body.text()); }
    catch (error: unknown) { if (error instanceof SyntaxError) return; throw error; }
    const selector = MissionGoalWorkersQuerySchema.safeParse({ operation: op.data, runtimeSlot: machine.runtimeSlot, goalId: input?.goalId });
    if (!selector.success || selector.data.operation !== op.data) return;
    goalId = selector.data.goalId;
  }
  const claims = claimsSchema.safeParse({
    aud: audience, sub: identity.userId, iat: now,
    exp: Math.min(now + MISSION_WORKER_TTL_SECONDS, identity.sessionExpiresAt ?? Infinity, token?.exp ?? Infinity),
    machineId: machine.machineId, slot: machine.runtimeSlot, operation: op.data, goalId,
    caller: token ? { kind: "token", tokenId: token.tid, slots: token.cmp } : { kind: "owner" },
  });
  if (!claims.success || claims.data.exp <= now) return;
  headers.set(MISSION_WORKER_SOURCE_HEADER, await new SignJWT(claims.data)
    .setProtectedHeader({ alg: "HS256", typ: "matrix-mission-worker-source+jwt" }).sign(key(secret)));
}

export async function readMissionWorkerAdmission(ticket: string, secret: string, query: MissionGoalWorkersQuery,
  now = Math.floor(Date.now() / 1000)) {
  if (!ticket || ticket.length > 6144 || !secret) return null;
  try {
    const { payload } = await jwtVerify(ticket, key(secret), { algorithms: ["HS256"], typ: "matrix-mission-worker-source+jwt",
      audience, currentDate: new Date(now * 1000) });
    const parsed = claimsSchema.safeParse(payload);
    if (!parsed.success) return null;
    const c = parsed.data;
    if (c.iat > now || c.exp <= now || c.exp - c.iat > MISSION_WORKER_TTL_SECONDS || c.operation !== query.operation
      || c.goalId !== (query.operation === "agents.goals.get" ? query.goalId : null)
      || (c.caller.kind === "token" && c.caller.slots && (!c.caller.slots.includes(c.slot) || !c.caller.slots.includes(query.runtimeSlot)))) return null;
    return c;
  } catch (error: unknown) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}
