import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  MemoryForgetSchema, MemoryIdSchema, MemoryItemResponseSchema, MemoryListQuerySchema, MemoryListResponseSchema,
  MemoryPatchSchema, MemoryRevisionRequestSchema, MemorySettingsSchema, MemorySettingsUpdateSchema, MemoryUsagesResponseSchema,
} from "@matrix-os/contracts";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import { MemoryConflictError, MemoryLimitError, MemoryNotFoundError, MemoryNotStoredError, MemoryUnavailableError } from "./errors.js";
import { MemoryDuplicateError, type MemoryOwner, type MemoryRepository } from "./repository.js";

const ID = "{umem_[A-Za-z0-9_-]{8,64}}";

/** One mapper: typed errors in, short allowlisted sentences out. Memory content and raw errors never leave. */
function memoryFailure(context: Context, error: unknown) {
  if (error instanceof Error && error.name === "BodyLimitError") return context.json({ error: { code: "too_large", message: "Request body too large." } }, 413);
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Memory request failed");
    if (mapped.log) console.error("[memory] Request principal misconfigured:", error.name);
    return context.json(mapped.body, mapped.status);
  }
  if (error instanceof SyntaxError || (typeof error === "object" && error !== null && "issues" in error)) {
    return context.json({ error: { code: "invalid", message: "Invalid request." } }, 400);
  }
  if (error instanceof MemoryNotFoundError) return context.json({ error: { code: "not_found", message: "That memory no longer exists." } }, 404);
  if (error instanceof MemoryConflictError) {
    return context.json({ error: { code: "conflict", message: "Changed elsewhere.", currentRevision: error.currentRevision } }, 409);
  }
  if (error instanceof MemoryDuplicateError) return context.json({ error: { code: "duplicate", message: "Matrix already remembers this." } }, 409);
  if (error instanceof MemoryLimitError) {
    return context.json({ error: { code: "limit", message: error.limit === "pinned"
      ? "You can pin up to 50 memories. Unpin one first." : "Too many forgotten-for-good memories. Remove one first." } }, 409);
  }
  if (error instanceof MemoryNotStoredError) return context.json({ error: { code: "not_stored", message: "Memory is paused." } }, 409);
  if (error instanceof MemoryUnavailableError) console.warn("[memory] Unavailable:", error.reason);
  else console.error("[memory] Request failed:", error instanceof Error ? error.name : "UnknownError");
  return context.json({ error: { code: "unavailable", message: "Memory is unavailable right now. Try again." } }, 503);
}

/** R14 Memory view routes. Owner session only (scoped tokens arrive with WS-2's registry). */
export function createMemoryRoutes(options: {
  repository: MemoryRepository | null;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}): Hono {
  const routes = new Hono();
  const access = (context: Context): { owner: MemoryOwner; repository: MemoryRepository } => {
    const owner = { type: "personal" as const, ownerId: options.getPrincipal(context).userId };
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new MemoryUnavailableError("studio_v2_chat is off");
    if (!options.repository) throw new MemoryUnavailableError("memory repository missing");
    return { owner, repository: options.repository };
  };
  const id = (context: Context) => MemoryIdSchema.parse(context.req.param("id"));
  const small = bodyLimit({ maxSize: 4 * 1024 });
  const medium = bodyLimit({ maxSize: 8 * 1024 });

  routes.get("/api/memory", async (context) => {
    try {
      const { owner, repository } = access(context);
      const query = MemoryListQuerySchema.parse({
        ...(context.req.query("tab") ? { tab: context.req.query("tab") } : {}),
        ...(context.req.query("q") ? { q: context.req.query("q") } : {}),
        ...(context.req.query("limit") ? { limit: context.req.query("limit") } : {}),
        ...(context.req.query("cursor") ? { cursor: context.req.query("cursor") } : {}),
        ...(context.req.query("state") ? { state: context.req.query("state") } : {}),
        ...(context.req.query("sourceRef") ? { sourceRef: context.req.query("sourceRef") } : {}),
        ...(context.req.query("includeSuggested") === "true" ? { includeSuggested: true } : {}),
      });
      if (query.tab === "rabbits") return context.json({ error: { code: "invalid", message: "Rabbit memories are listed by Rabbits." } }, 400);
      return context.json(MemoryListResponseSchema.parse(await repository.list(owner, query)));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.get("/api/memory/settings", async (context) => {
    try {
      const { owner, repository } = access(context);
      return context.json(MemorySettingsSchema.parse(await repository.settings(owner)));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.put("/api/memory/settings", small, async (context) => {
    try {
      const { owner, repository } = access(context);
      const input = MemorySettingsUpdateSchema.parse(await context.req.json());
      return context.json(MemorySettingsSchema.parse(await repository.setSettings(owner, input)));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.get(`/api/memory/:id${ID}/usages`, async (context) => {
    try {
      const { owner, repository } = access(context);
      return context.json(MemoryUsagesResponseSchema.parse({ usages: await repository.usages(owner, id(context)) }));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.get(`/api/memory/:id${ID}`, async (context) => {
    try {
      const { owner, repository } = access(context);
      return context.json(MemoryItemResponseSchema.parse({ item: await repository.get(owner, id(context)) }));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.patch(`/api/memory/:id${ID}`, medium, async (context) => {
    try {
      const { owner, repository } = access(context);
      const patch = MemoryPatchSchema.parse(await context.req.json());
      return context.json(MemoryItemResponseSchema.parse({ item: await repository.update(owner, id(context), patch) }));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.post(`/api/memory/:id${ID}/forget`, medium, async (context) => {
    try {
      const { owner, repository } = access(context);
      const input = MemoryForgetSchema.parse(await context.req.json());
      return context.json(await repository.forget(owner, id(context), input));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.post(`/api/memory/:id${ID}/restore`, medium, async (context) => {
    try {
      const { owner, repository } = access(context);
      const input = MemoryRevisionRequestSchema.parse(await context.req.json());
      return context.json(MemoryItemResponseSchema.parse({ item: await repository.restore(owner, id(context), input.baseRevision) }));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  routes.post(`/api/memory/:id${ID}/confirm`, medium, async (context) => {
    try {
      const { owner, repository } = access(context);
      const input = MemoryRevisionRequestSchema.parse(await context.req.json());
      return context.json(MemoryItemResponseSchema.parse({ item: await repository.confirm(owner, id(context), input.baseRevision) }));
    } catch (error: unknown) { return memoryFailure(context, error); }
  });
  return routes;
}
