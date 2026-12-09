import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  MATRIX_RABBIT_ID, RABBIT_ERROR_HTTP, RabbitIdSchema, RabbitMemoryEditRequestSchema, RabbitMemoryItemIdSchema, RabbitMemoryPinRequestSchema,
  RabbitAutonomyRequestSchema, RabbitPatchRequestSchema, RabbitPauseRequestSchema, RabbitRevisionRequestSchema, deriveLifeEvents,
} from "@matrix-os/contracts/rabbits";
import type { z } from "zod/v4";
import { RabbitError } from "./errors.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { RabbitConflictError, type RabbitProfileService } from "./profile-service.js";

type Principal = RequestPrincipal & { scopes?: readonly string[] };

/** Mounts R.2 profile, edit, lifecycle and memory routes on the rabbit router. */
export function registerRabbitProfileRoutes(routes: Hono, options: {
  profiles: RabbitProfileService;
  getPrincipal(context: Context): Principal;
  limit: MiddlewareHandler;
  now?: () => Date;
}): void {
  const now = options.now ?? (() => new Date());
  const principal = (context: Context, scope: "rabbits.read" | "rabbits.write") => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes(scope)) throw new RabbitError("forbidden");
    return value;
  };
  const requireOwnerSession = (context: Context, value: Principal) => {
    if (value.scopes || !isInteractiveOwnerPrincipal(context, value)) throw new RabbitError("forbidden");
  };
  const rabbitId = (context: Context) => {
    const parsed = RabbitIdSchema.safeParse(context.req.param("rabbitId"));
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  /**
   * The rabbit is the built-in assistant: its prompt and runtime controls are not the rabbit record, so pause,
   * autonomy and character edits would save without effect. They are refused (look and pronouns stay editable).
   */
  const notTheRabbit = (id: string) => { if (id === MATRIX_RABBIT_ID) throw new RabbitError("forbidden"); };
  const THE_RABBIT_EDITABLE: ReadonlySet<string> = new Set(["baseRevision", "look", "pronouns"]);
  const itemId = (context: Context) => {
    const parsed = RabbitMemoryItemIdSchema.safeParse(context.req.param("itemId"));
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  const body = async <S extends z.ZodType>(context: Context, schema: S): Promise<z.infer<S>> => {
    const parsed = schema.safeParse(await context.req.json());
    if (!parsed.success) throw new RabbitError("invalid_request");
    return parsed.data;
  };
  const json = (context: Context, payload: unknown, status: 200 | 201 = 200) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(payload, status);
  };
  /** A conflict keeps the user's value on the client: answer with the server's current profile. */
  const guard = async (context: Context, work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (error: unknown) {
      if (!(error instanceof RabbitConflictError)) throw error;
      context.header("Cache-Control", "private, no-store");
      return context.json({ code: "conflict", message: RABBIT_ERROR_HTTP.conflict.message, current: error.current }, 409);
    }
  };

  routes.get("/api/rabbits/:rabbitId/profile", async (context) =>
    json(context, { profile: await options.profiles.profile(principal(context, "rabbits.read").userId, rabbitId(context)) }));
  routes.patch("/api/rabbits/:rabbitId", options.limit, (context) => guard(context, async () => {
    const value = principal(context, "rabbits.write");
    const id = rabbitId(context);
    const request = await body(context, RabbitPatchRequestSchema);
    if (id === MATRIX_RABBIT_ID && Object.keys(request).some((key) => !THE_RABBIT_EDITABLE.has(key))) throw new RabbitError("forbidden");
    if (request.workIdentity !== undefined) requireOwnerSession(context, value);
    return json(context, { profile: await options.profiles.patch(value.userId, id, request) });
  }));
  /**
   * FR-16: changing autonomy is human-only. A WS-2 scoped token, MCP client or
   * another rabbit never may, even with rabbits.admin.
   */
  routes.post("/api/rabbits/:rabbitId/autonomy", options.limit, (context) => guard(context, async () => {
    const value = options.getPrincipal(context);
    // Owner session only: not a configured-owner/dev identity, run bearer or scoped token.
    requireOwnerSession(context, value);
    const request = await body(context, RabbitAutonomyRequestSchema);
    notTheRabbit(rabbitId(context));
    return json(context, { profile: await options.profiles.setAutonomy(value.userId, rabbitId(context), request) });
  }));
  routes.post("/api/rabbits/:rabbitId/pause", options.limit, (context) => guard(context, async () => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, RabbitPauseRequestSchema);
    notTheRabbit(rabbitId(context));
    return json(context, { profile: await options.profiles.pause(userId, rabbitId(context), request.baseRevision, request.until) });
  }));
  routes.post("/api/rabbits/:rabbitId/resume", options.limit, (context) => guard(context, async () => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, RabbitRevisionRequestSchema);
    return json(context, { profile: await options.profiles.resume(userId, rabbitId(context), request.baseRevision) });
  }));
  routes.post("/api/rabbits/:rabbitId/archive", options.limit, (context) => guard(context, async () => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, RabbitRevisionRequestSchema);
    await options.profiles.archive(userId, rabbitId(context), request.baseRevision);
    return json(context, { archived: true });
  }));
  routes.post("/api/rabbits/:rabbitId/unarchive", options.limit, async (context) => {
    const { userId } = principal(context, "rabbits.write");
    return json(context, { profile: await options.profiles.unarchive(userId, rabbitId(context)) });
  });
  routes.get("/api/rabbits/:rabbitId/life-events", async (context) => {
    const profile = await options.profiles.profile(principal(context, "rabbits.read").userId, rabbitId(context));
    return json(context, { events: deriveLifeEvents({ createdAt: profile.createdAt, now: now() }) });
  });
  routes.get("/api/rabbits/:rabbitId/memory", async (context) =>
    json(context, { items: await options.profiles.memories(principal(context, "rabbits.read").userId, rabbitId(context)) }));
  for (const [action, pinned] of [["pin", true], ["unpin", false]] as const) {
    routes.post(`/api/rabbits/:rabbitId/memory/:itemId/${action}`, options.limit, async (context) => {
      const { userId } = principal(context, "rabbits.write");
      const request = await body(context, RabbitMemoryPinRequestSchema);
      return json(context, { item: await options.profiles.pinMemory(userId, rabbitId(context), itemId(context), request.baseRevision, pinned) });
    });
  }
  routes.patch("/api/rabbits/:rabbitId/memory/:itemId", options.limit, async (context) => {
    const { userId } = principal(context, "rabbits.write");
    const request = await body(context, RabbitMemoryEditRequestSchema);
    return json(context, { item: await options.profiles.editMemory(userId, rabbitId(context), itemId(context), request.baseRevision, request.content) });
  });
}
