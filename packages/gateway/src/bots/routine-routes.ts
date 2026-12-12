import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { ChatAgentIdSchema, BotRoutineIdSchema, CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { BotRoutineControlSchema } from "@matrix-os/contracts";
import { BotRoutineCenterQuerySchema, BotRoutineEditRequestSchema, BotRoutineOriginWireVersionSchema, BOT_ROUTINE_ORIGIN_ACCEPT } from "@matrix-os/contracts";
import { BOT_ROUTINES_PATH, BOUND_ROUTINE_CONTROL_ACTION, SCHEDULE_CONTROL_HEADER, SCHEDULE_ROUTINE_CONTROL_VERSION } from "@matrix-os/contracts/schedules";
import { processRuntimeIdentity } from "../chat/expected-target.js";
import { BotStateError } from "./repositories/shared.js";
import type { BotRoutineExecution } from "./routine-execution.js";
import { isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
const errors = {
  invalid_request: [400, "The request is invalid."],
  forbidden: [403, "This action requires an owner session."],
  not_found: [404, "Not found."],
  conflict: [409, "This changed. Refresh and try again."],
  rate_limited: [429, "You have reached the routine limit."],
  unavailable: [503, "Routines are temporarily unavailable."]
} as const;
function error(c: Context, code: keyof typeof errors) {
  c.header("Cache-Control", "private, no-store");
  return c.json({
    code,
    message: errors[code][1]
  }, errors[code][0]);
}
const originVersions = z.array(BotRoutineOriginWireVersionSchema).max(1);
function includesOrigin(c: Context) {
  const version = originVersions.parse(c.req.queries("originVersion") ?? [])[0];
  return version === undefined ? c.req.header("Accept") === BOT_ROUTINE_ORIGIN_ACCEPT : version === "1";
}

const BoundRoutineControlSchema = BotRoutineControlSchema.extend({ status: z.enum(["active", "paused"]) });

function routineTargetFailure(c: Context, principal: RequestPrincipal, required: boolean) {
  const expected = parseChatExpectedTargetHeader(c.req.header(CHAT_EXPECTED_TARGET_HEADER));
  if (expected.status === "absent" && !required) return null;
  if (expected.status !== "present") return error(c, "invalid_request");
  if (!isInteractiveOwnerPrincipal(c, principal)) return error(c, "forbidden");
  const runtime = processRuntimeIdentity();
  if (!runtime.machineId) return error(c, "unavailable");
  const { ownerId, machineId, runtimeSlot } = expected.target;
  return ownerId === principal.userId && machineId === runtime.machineId && runtimeSlot === runtime.runtimeSlot
    ? null : error(c, "conflict");
}

export function createBotRoutineRoutes(deps: {
  routines?: Pick<BotRoutineExecution, "list" | "control"> & Partial<Pick<BotRoutineExecution, "center" | "detail" | "requestEdit" | "controlOwner">>;
  getPrincipal(c: Context): RequestPrincipal;
}) {
  const app = new Hono(),
    limit = bodyLimit({
      maxSize: 64 * 1024,
      onError: c => {
        c.header("Cache-Control", "private, no-store");
        return c.json({
          code: "invalid_request",
          message: "The request is too large."
        }, 413);
      }
    });
  app.onError((e: unknown, c) => {
    if (isRequestPrincipalError(e)) {
      const mapped = mapRequestPrincipalError(e);
      return c.json(mapped.body, mapped.status);
    }
    if (e instanceof z.ZodError || e instanceof SyntaxError) return error(c, "invalid_request");
    if (e instanceof BotStateError) return error(c, e.code === "not_found" ? "not_found" : ["conflict", "revision_conflict", "invalid_transition"].includes(e.code) ? "conflict" : e.code === "capacity_exceeded" ? "rate_limited" : "invalid_request");
    console.warn("[bots] routine request unavailable", e instanceof Error ? e.name : "UnknownError");
    return error(c, "unavailable");
  });
  app.get(BOT_ROUTINES_PATH, async c => {
    const principal = deps.getPrincipal(c);
    const refused = routineTargetFailure(c, principal, false);
    if (refused) return refused;
    const { runtime, originVersion, ...query } = z.object({ runtime: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional() }).passthrough().parse(c.req.query());
    const input = BotRoutineCenterQuerySchema.parse(query);
    if (!deps.routines?.center) return error(c, "unavailable");
    c.header("Cache-Control", "private, no-store");
    const result = includesOrigin(c) ? await deps.routines.center(principal.userId, input, true)
      : await deps.routines.center(principal.userId, input);
    if (c.req.header(CHAT_EXPECTED_TARGET_HEADER) && deps.routines.controlOwner) c.header(SCHEDULE_CONTROL_HEADER, SCHEDULE_ROUTINE_CONTROL_VERSION);
    return c.json(result);
  });
  app.get(`${BOT_ROUTINES_PATH}/:routineId`, async c => {
    const principal = deps.getPrincipal(c), routineId = BotRoutineIdSchema.parse(c.req.param("routineId"));
    const refused = routineTargetFailure(c, principal, false);
    if (refused) return refused;
    if (!deps.routines?.detail) return error(c, "unavailable");
    c.header("Cache-Control", "private, no-store");
    return c.json(await deps.routines.detail(principal.userId, routineId, includesOrigin(c)));
  });
  async function control(c: Context, bound: boolean) {
    const principal = deps.getPrincipal(c), routineId = BotRoutineIdSchema.parse(c.req.param("routineId"));
    const refused = routineTargetFailure(c, principal, bound);
    if (refused) return refused;
    const input = (bound ? BoundRoutineControlSchema : BotRoutineControlSchema).parse(await c.req.json());
    if (!deps.routines?.controlOwner) return error(c, "unavailable");
    const result = await deps.routines.controlOwner(principal.userId, routineId, input);
    c.header("Cache-Control", "private, no-store");
    return c.json({ routineId: result.routineId, status: result.status, revision: result.revision });
  }
  app.post(`${BOT_ROUTINES_PATH}/:routineId/control`, limit, (c) => control(c, false));
  app.post(`${BOT_ROUTINES_PATH}/:routineId/${BOUND_ROUTINE_CONTROL_ACTION}`, limit, (c) => control(c, true));
  app.post("/api/bot-routines/:routineId/review", limit, async c => {
    const principal = deps.getPrincipal(c), routineId = BotRoutineIdSchema.parse(c.req.param("routineId"));
    const input = BotRoutineEditRequestSchema.parse(await c.req.json());
    if (!deps.routines?.requestEdit) return error(c, "unavailable");
    c.header("Cache-Control", "private, no-store");
    return c.json(await deps.routines.requestEdit(principal.userId, routineId, input));
  });
  app.get("/api/chat-agents/:agentId/routines", async c => {
    const principal = deps.getPrincipal(c),
      agent = ChatAgentIdSchema.safeParse(c.req.param("agentId"));
    if (!agent.success) return error(c, "invalid_request");
    if (!deps.routines) return error(c, "unavailable");
    c.header("Cache-Control", "private, no-store");
    return c.json({
      routines: await deps.routines.list(principal.userId, agent.data)
    });
  });
  app.post("/api/chat-agents/:agentId/routines/:routineId/control", limit, async c => {
    const principal = deps.getPrincipal(c),
      agent = ChatAgentIdSchema.safeParse(c.req.param("agentId")),
      routine = BotRoutineIdSchema.safeParse(c.req.param("routineId"));
    if (!agent.success || !routine.success) return error(c, "invalid_request");
    const body = BotRoutineControlSchema.parse(await c.req.json());
    if (!deps.routines) return error(c, "unavailable");
    const result = await deps.routines.control(principal.userId, agent.data, routine.data, body);
    c.header("Cache-Control", "private, no-store");
    return c.json({
      routineId: result.routineId,
      status: result.status,
      revision: result.revision
    });
  });
  return app;
}
