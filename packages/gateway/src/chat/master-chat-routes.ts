import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CanonicalChatRecordSchema, EnsureMasterChatRequestSchema, MasterChatListResponseSchema, MasterChatResponseSchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import type { MasterChat, MasterChatRepository } from "./master-chat-repository.js";
import { Ws5UnavailableError, ws5RouteFailure } from "./ws5-route-errors.js";
import { ws5GateEnabled } from "./ws5-gates.js";

const LABEL = "chat/master";

function project(master: MasterChat) {
  return MasterChatResponseSchema.parse({ scope: master.scope, record: CanonicalChatRecordSchema.parse(master.record) });
}

/** R11 master chats. Mounted ahead of the canonical `/api/chats/:chatId` routes. */
export function createMasterChatRoutes(options: {
  repository: MasterChatRepository | null;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}): Hono {
  const routes = new Hono();
  const owner = (context: Context) => ({ type: "personal" as const, ownerId: options.getPrincipal(context).userId });
  const repository = () => {
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new Ws5UnavailableError("studio_v2_chat is off");
    if (!options.repository) throw new Ws5UnavailableError("master chat repository missing");
    return options.repository;
  };
  routes.get("/api/chats/master", async (context) => {
    try {
      const masters = await repository().list(owner(context));
      return context.json(MasterChatListResponseSchema.parse({ masters: masters.map(project) }));
    } catch (error: unknown) { return ws5RouteFailure(context, error, LABEL); }
  });
  routes.post("/api/chats/master", bodyLimit({ maxSize: 4 * 1024 }), async (context) => {
    try {
      const principalOwner = owner(context);
      const input = EnsureMasterChatRequestSchema.parse(await context.req.json());
      return context.json(project(await repository().ensure(principalOwner, input.scope)));
    } catch (error: unknown) { return ws5RouteFailure(context, error, LABEL); }
  });
  return routes;
}
