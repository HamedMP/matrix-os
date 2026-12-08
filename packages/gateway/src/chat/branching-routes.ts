import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CanonicalChatIdSchema, CanonicalChatRecordSchema, CanonicalForkChatRequestSchema, CanonicalForkChatResponseSchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { ChatForkGoogleContextError, ChatForkTargetError, ChatForkTooLargeError, type ChatForkRepository } from "./fork-repository.js";
import { ws5GateEnabled } from "./ws5-gates.js";
import { Ws5UnavailableError, ws5RouteFailure, ws5SafeError } from "./ws5-route-errors.js";

const LABEL = "chat/branching";

export interface ChatBranchingRouteOptions {
  fork: ChatForkRepository | null;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}

function branchingFailure(context: Context, error: unknown) {
  if (error instanceof ChatForkTooLargeError) {
    return context.json({ error: ws5SafeError("resource_unavailable", "This chat is too long to fork here. Fork from an earlier reply.") }, 413);
  }
  if (error instanceof ChatForkGoogleContextError) {
    return context.json({ error: ws5SafeError("chat_conflict", "Chats with Google data can't be forked yet.") }, 409);
  }
  if (error instanceof ChatForkTargetError) {
    return context.json({ error: ws5SafeError("chat_conflict", "That reply can't be forked. Refresh and try again.") }, 409);
  }
  return ws5RouteFailure(context, error, LABEL);
}

/** R1 fork (and, from A2, rewind). Off with `studio_v2_chat` or `MATRIX_CHAT_BRANCHING=off`: 503, never 404. */
export function createChatBranchingRoutes(options: ChatBranchingRouteOptions): Hono {
  const routes = new Hono();
  const owner = (context: Context) => ({ type: "personal" as const, ownerId: options.getPrincipal(context).userId });
  const gate = () => {
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new Ws5UnavailableError("studio_v2_chat is off");
  };
  routes.post("/api/chats/:chatId/fork", bodyLimit({ maxSize: 8 * 1024 }), async (context) => {
    try {
      const forker = owner(context);
      gate();
      if (!options.fork) throw new Ws5UnavailableError("fork repository missing");
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const request = CanonicalForkChatRequestSchema.parse(await context.req.json());
      const result = await options.fork.fork(forker, chatId, request);
      return context.json(CanonicalForkChatResponseSchema.parse({
        record: CanonicalChatRecordSchema.parse(result.record), parent: result.parent, copiedMessages: result.copiedMessages,
      }), 201);
    } catch (error: unknown) { return branchingFailure(context, error); }
  });
  return routes;
}
