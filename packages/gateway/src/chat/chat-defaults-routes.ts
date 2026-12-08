import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ChatDefaultsProjectIdSchema, ChatDefaultsSchema, UpdateChatDefaultRequestSchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { ChatDefaultsConflictError, ChatDefaultsLimitError, type ChatDefaultsRepository } from "./chat-defaults-repository.js";
import { ws5GateEnabled } from "./ws5-gates.js";
import { Ws5UnavailableError, ws5RouteFailure, ws5SafeError } from "./ws5-route-errors.js";

const LABEL = "chat/defaults";
/** A selection is at most ~9 KiB (32 options); anything larger is not a selection. */
const MAX_BODY_BYTES = 16 * 1024;

function defaultsFailure(context: Context, error: unknown) {
  if (error instanceof ChatDefaultsConflictError) {
    return context.json({
      error: ws5SafeError("chat_conflict", "Chat defaults changed elsewhere. Refresh and try again."),
      currentRevision: error.currentRevision,
    }, 409);
  }
  if (error instanceof ChatDefaultsLimitError) {
    return context.json({ error: ws5SafeError("resource_unavailable", "Too many project defaults. Clear one in Settings first.") }, 409);
  }
  return ws5RouteFailure(context, error, LABEL);
}

/**
 * Owner-scoped Chat defaults (WS-5, D61): the Settings "New chats" row and per-project defaults, shared by Web and
 * Electron. Off with `studio_v2_chat`: 503, never 404.
 */
export function createChatDefaultsRoutes(options: {
  repository: ChatDefaultsRepository | null;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}): Hono {
  const routes = new Hono();
  const access = (context: Context) => {
    const owner = { type: "personal" as const, ownerId: options.getPrincipal(context).userId };
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new Ws5UnavailableError("studio_v2_chat is off");
    if (!options.repository) throw new Ws5UnavailableError("chat defaults repository missing");
    return { owner, repository: options.repository };
  };
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES });

  routes.get("/api/chat/defaults", async (context) => {
    try {
      const { owner, repository } = access(context);
      return context.json(ChatDefaultsSchema.parse(await repository.get(owner)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  routes.put("/api/chat/defaults/new-chat", limit, async (context) => {
    try {
      const { owner, repository } = access(context);
      const input = UpdateChatDefaultRequestSchema.parse(await context.req.json());
      return context.json(ChatDefaultsSchema.parse(await repository.setNewChat(owner, input)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  routes.put("/api/chat/defaults/projects/:projectId", limit, async (context) => {
    try {
      const { owner, repository } = access(context);
      const projectId = ChatDefaultsProjectIdSchema.parse(context.req.param("projectId"));
      const input = UpdateChatDefaultRequestSchema.parse(await context.req.json());
      return context.json(ChatDefaultsSchema.parse(await repository.setProject(owner, projectId, input)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  return routes;
}
