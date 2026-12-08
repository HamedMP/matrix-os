import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  ChatDefaultsProjectIdSchema, ChatDefaultsSchema, UpdateChatDefaultRequestSchema,
  type CanonicalProviderCatalog, type ChatDefaultSelection, type ChatDefaultsWriteTarget,
} from "@matrix-os/contracts";
import { chatDefaultRouteOffered } from "./chat-defaults-validation.js";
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
  /** The owner's Provider V3 chat catalog; writes are checked against it (D61) and refused while it is missing. */
  providerCatalog?: { getCatalog(principal: RequestPrincipal): Promise<CanonicalProviderCatalog> } | null;
  /** This gateway's physical computer, as its system info reports it; checked against a guarded write's target. */
  runtimeIdentity?: () => { machineId: string | null; runtimeSlot: string };
}): Hono {
  const runtimeIdentity = options.runtimeIdentity ?? (() => ({
    machineId: process.env.MATRIX_MACHINE_ID ?? null, runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "primary",
  }));
  /**
   * A guarded write (hosted Settings) names the owner and computer it is for; the cookie-routed request may have
   * reached another one. Refuse before any write unless all three match. Unguarded writes are unchanged.
   */
  const targetRefusal = (context: Context, principal: RequestPrincipal, target: ChatDefaultsWriteTarget | undefined) => {
    if (!target) return null;
    const here = runtimeIdentity();
    if (!here.machineId) throw new Ws5UnavailableError("runtime machine identity missing");
    if (target.ownerId === principal.userId && target.machineId === here.machineId && target.runtimeSlot === here.runtimeSlot) return null;
    return context.json({
      error: ws5SafeError("chat_unavailable", "This computer or account changed. Reload Settings and try again."),
    }, 409);
  };
  const routes = new Hono();
  const access = (context: Context) => {
    const principal = options.getPrincipal(context);
    const owner = { type: "personal" as const, ownerId: principal.userId };
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new Ws5UnavailableError("studio_v2_chat is off");
    if (!options.repository) throw new Ws5UnavailableError("chat defaults repository missing");
    return { principal, owner, repository: options.repository };
  };
  /** Null for a route Provider V3 does not offer; clearing a default needs no catalog. */
  const offered = async (principal: RequestPrincipal, selection: ChatDefaultSelection | null) => {
    if (selection === null) return true;
    if (!options.providerCatalog) throw new Ws5UnavailableError("provider catalog missing");
    return chatDefaultRouteOffered(await options.providerCatalog.getCatalog(principal), selection);
  };
  const notOffered = (context: Context) => context.json({
    error: ws5SafeError("provider_unavailable", "That agent or model can't be a default. Choose one from the list."),
  }, 400);
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES });

  routes.get("/api/chat/defaults", async (context) => {
    try {
      const { owner, repository } = access(context);
      return context.json(ChatDefaultsSchema.parse(await repository.get(owner)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  routes.put("/api/chat/defaults/new-chat", limit, async (context) => {
    try {
      const { principal, owner, repository } = access(context);
      const input = UpdateChatDefaultRequestSchema.parse(await context.req.json());
      const refused = targetRefusal(context, principal, input.expectedTarget);
      if (refused) return refused;
      if (!await offered(principal, input.selection)) return notOffered(context);
      return context.json(ChatDefaultsSchema.parse(await repository.setNewChat(owner, input)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  routes.put("/api/chat/defaults/projects/:projectId", limit, async (context) => {
    try {
      const { principal, owner, repository } = access(context);
      const projectId = ChatDefaultsProjectIdSchema.parse(context.req.param("projectId"));
      const input = UpdateChatDefaultRequestSchema.parse(await context.req.json());
      const refused = targetRefusal(context, principal, input.expectedTarget);
      if (refused) return refused;
      if (!await offered(principal, input.selection)) return notOffered(context);
      return context.json(ChatDefaultsSchema.parse(await repository.setProject(owner, projectId, input)));
    } catch (error: unknown) { return defaultsFailure(context, error); }
  });
  return routes;
}
