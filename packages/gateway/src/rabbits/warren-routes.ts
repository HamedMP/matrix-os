import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  MATRIX_RABBIT_ID, RabbitRelationshipCreateRequestSchema, RabbitRelationshipIdSchema, WarrenCardCreateRequestSchema, WarrenCardDeleteRequestSchema, WarrenCardIdSchema, WarrenCardPatchRequestSchema, WarrenCreateRequestSchema,
  WarrenDeleteRequestSchema, WarrenIdSchema, WarrenMemberRequestSchema, WarrenMemoryCreateRequestSchema, WarrenMemoryIdSchema,
} from "@matrix-os/contracts/rabbits";
import type { z } from "zod/v4";
import { RabbitError } from "./errors.js";
import type { RabbitService } from "./service.js";
import type { RabbitWarrenService } from "./warrens.js";
import type { RabbitRelationshipService } from "./relationships.js";

type Principal = { userId: string; scopes?: readonly string[] };

/** R.6 warrens. Mount before `/api/rabbits/:rabbitId` so `warrens` is never read as a rabbit id. */
export function registerRabbitWarrenRoutes(routes: Hono, options: {
  warrens: RabbitWarrenService;
  relationships?: RabbitRelationshipService;
  rabbits: RabbitService;
  getPrincipal(context: Context): Principal;
  limit: MiddlewareHandler;
}): void {
  const who = (context: Context, scope: "rabbits.read" | "rabbits.write") => {
    const value = options.getPrincipal(context);
    if (value.scopes && !value.scopes.includes(scope)) throw new RabbitError("forbidden");
    return value.userId;
  };
  const param = <S extends z.ZodType>(context: Context, name: string, schema: S): z.infer<S> => {
    const parsed = schema.safeParse(context.req.param(name));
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
  const warrenId = (context: Context) => param(context, "warrenId", WarrenIdSchema);

  if (options.relationships) {
    const relationships = options.relationships;
    routes.get("/api/rabbits/relationships", async (context) => json(context, { relationships: await relationships.list(who(context, "rabbits.read")) }));
    routes.post("/api/rabbits/relationships", options.limit, async (context) => {
      const userId = who(context, "rabbits.write");
      const request = await body(context, RabbitRelationshipCreateRequestSchema);
      const live = await options.rabbits.reconcile(userId);
      for (const node of [request.from, request.to]) {
        if (node.kind === "rabbit" && node.ref !== MATRIX_RABBIT_ID && !live.has(node.ref)) throw new RabbitError("not_found");
      }
      return json(context, { relationship: await relationships.add(userId, request) }, 201);
    });
    routes.delete("/api/rabbits/relationships/:relationshipId", options.limit, async (context) => {
      await relationships.remove(who(context, "rabbits.write"), param(context, "relationshipId", RabbitRelationshipIdSchema));
      return json(context, { removed: true });
    });
  }
  routes.get("/api/rabbits/warrens", async (context) => json(context, { warrens: await options.warrens.list(who(context, "rabbits.read")) }));
  routes.post("/api/rabbits/warrens", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    return json(context, { warren: await options.warrens.create(userId, await body(context, WarrenCreateRequestSchema)) }, 201);
  });
  routes.get("/api/rabbits/warrens/:warrenId", async (context) =>
    json(context, { warren: await options.warrens.get(who(context, "rabbits.read"), warrenId(context)) }));
  routes.delete("/api/rabbits/warrens/:warrenId", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    // The board revision the caller last saw: a delete based on an older board answers 409 and deletes nothing.
    const request = await body(context, WarrenDeleteRequestSchema);
    await options.warrens.remove(userId, warrenId(context), request.baseRevision);
    return json(context, { removed: true });
  });
  routes.post("/api/rabbits/warrens/:warrenId/members", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenMemberRequestSchema);
    const live = await options.rabbits.reconcile(userId);
    const warren = await options.warrens.addMember(userId, warrenId(context), request.baseRevision, request.member,
      (rabbitId) => rabbitId === MATRIX_RABBIT_ID || live.has(rabbitId));
    return json(context, { warren });
  });
  routes.delete("/api/rabbits/warrens/:warrenId/members", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenMemberRequestSchema);
    return json(context, { warren: await options.warrens.removeMember(userId, warrenId(context), request.baseRevision, request.member) });
  });
  routes.post("/api/rabbits/warrens/:warrenId/cards", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenCardCreateRequestSchema);
    return json(context, { card: await options.warrens.addCard(userId, warrenId(context), request) }, 201);
  });
  routes.patch("/api/rabbits/warrens/:warrenId/cards/:cardId", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenCardPatchRequestSchema);
    return json(context, { card: await options.warrens.patchCard(userId, warrenId(context), param(context, "cardId", WarrenCardIdSchema), request) });
  });
  routes.delete("/api/rabbits/warrens/:warrenId/cards/:cardId", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenCardDeleteRequestSchema);
    await options.warrens.removeCard(userId, warrenId(context), param(context, "cardId", WarrenCardIdSchema), request.baseRevision);
    return json(context, { removed: true });
  });
  routes.post("/api/rabbits/warrens/:warrenId/memory", options.limit, async (context) => {
    const userId = who(context, "rabbits.write");
    const request = await body(context, WarrenMemoryCreateRequestSchema);
    await options.warrens.addMemory(userId, warrenId(context), request.text);
    return json(context, { warren: await options.warrens.get(userId, warrenId(context)) }, 201);
  });
  routes.delete("/api/rabbits/warrens/:warrenId/memory/:itemId", options.limit, async (context) => {
    await options.warrens.removeMemory(who(context, "rabbits.write"), warrenId(context), param(context, "itemId", WarrenMemoryIdSchema));
    return json(context, { removed: true });
  });
}
