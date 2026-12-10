import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RabbitHandleSchema, RabbitIdSchema, RabbitListQuerySchema } from "@matrix-os/contracts/rabbits";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { RabbitError, rabbitErrorResponse } from "./errors.js";
import type { RabbitFeatureGate } from "./feature-gate.js";
import type { RabbitService } from "./service.js";
import { registerEmployeeMailboxes } from "./mailbox-routes.js";
import type { EmployeeMailboxes } from "./mailboxes.js";
import { registerRabbitProfileRoutes } from "./profile-routes.js";
import { registerRabbitHatchRoutes } from "./hatch-routes.js";
import { registerRabbitActivityRoutes } from "./activity-routes.js";
import { createRabbitActionPolicy, type RabbitActionPolicy } from "./action-policy.js";
import { registerRabbitNeedsRoutes } from "./needs-routes.js";
import { registerRabbitWarrenRoutes } from "./warren-routes.js";
import type { RabbitWarrenService } from "./warrens.js";
import type { HatchDraftRepository } from "./drafts.js";
import type { RabbitHatchService } from "./hatch-service.js";
import type { RabbitProfileService } from "./profile-service.js";
import { registerRabbitTemplateFileRoutes } from "./template-file-routes.js";
import { registerRabbitTemplateLinkRoutes } from "./template-link-routes.js";
import type { RabbitTemplateStore } from "./template-store.js";

export const RABBIT_BODY_LIMIT = 64 * 1024;

/** A WS-2 scoped-token principal carries scopes; session principals do not. */
type ScopedPrincipal = RequestPrincipal & { scopes?: readonly string[] };

const OPERATION_PRINCIPAL = Symbol("rabbit operation principal");

/** Reuse the native validation, authorization and service calls in-process with the dispatcher's verified principal. */
export function invokeRabbitRoute(routes: Hono, principal: RequestPrincipal, path: string, init: RequestInit): Promise<Response> {
  return Promise.resolve(routes.request(path, init, { [OPERATION_PRINCIPAL]: principal }));
}

function requireScope(principal: ScopedPrincipal, scope: "rabbits.read" | "rabbits.write"): void {
  if (principal.scopes && !principal.scopes.includes(scope)) throw new RabbitError("forbidden");
}

export function createRabbitRoutes(options: {
  service: RabbitService;
  profiles?: RabbitProfileService;
  mailboxes?: EmployeeMailboxes;
  hatching?: { drafts: HatchDraftRepository; hatch: RabbitHatchService };
  warrens?: RabbitWarrenService;
  relationships?: import("./relationships.js").RabbitRelationshipService;
  /** Owner database for activity and skills reads. */
  db?: import("kysely").Kysely<unknown>;
  homePath?: string;
  templateStore?: RabbitTemplateStore | null;
  /** The rules the bot runtime enforces; Needs you reads them to say what a grant may allow. Defaults to the owner database's. */
  policy?: Pick<RabbitActionPolicy, "grantable">;
  gate: RabbitFeatureGate;
  getPrincipal(context: Context): ScopedPrincipal;
}): Hono {
  const routes = new Hono();
  const getPrincipal = (context: Context): ScopedPrincipal =>
    (context.env as { [OPERATION_PRINCIPAL]?: RequestPrincipal } | undefined)?.[OPERATION_PRINCIPAL] ?? options.getPrincipal(context);
  const limit = bodyLimit({ maxSize: RABBIT_BODY_LIMIT, onError: (context) => rabbitErrorResponse(context, "invalid_request") });

  routes.onError((error: unknown, context) => {
    if (isRequestPrincipalError(error)) {
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.warn("[rabbits] principal context unavailable:", error.name);
      return context.json(mapped.body, mapped.status);
    }
    if (error instanceof RabbitError) return rabbitErrorResponse(context, error.code);
    if (error instanceof SyntaxError) return rabbitErrorResponse(context, "invalid_request");
    console.warn("[rabbits] request failed:", error instanceof Error ? error.name : "UnknownError");
    return rabbitErrorResponse(context, "unavailable");
  });

  const gated = async (context: Context, next: () => Promise<void>) => {
    // A disabled gate answers 503 `unavailable`, never 404 (2780 interfaces).
    if (!(await options.gate.isEnabled("studio_v2_rabbits"))) return rabbitErrorResponse(context, "unavailable");
    await next();
  };
  routes.use("/api/rabbits", gated);
  routes.use("/api/rabbits/*", gated);

  const list = async (principal: ScopedPrincipal, raw: unknown) => {
    requireScope(principal, "rabbits.read");
    const query = RabbitListQuerySchema.safeParse(raw);
    if (!query.success) throw new RabbitError("invalid_request");
    return options.service.list(principal.userId, query.data);
  };
  const get = async (principal: ScopedPrincipal, raw: unknown) => {
    requireScope(principal, "rabbits.read");
    const rabbitId = RabbitIdSchema.safeParse(raw);
    if (!rabbitId.success) throw new RabbitError("invalid_request");
    return { rabbit: await options.service.get(principal.userId, rabbitId.data) };
  };
  const json = (context: Context, body: unknown) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(body);
  };

  routes.get("/api/rabbits", async (context) => json(context, await list(getPrincipal(context), context.req.query())));
  if (options.db) registerRabbitActivityRoutes(routes, { db: options.db, rabbits: options.service, getPrincipal });
  if (options.db && options.profiles) {
    registerRabbitNeedsRoutes(routes, { db: options.db, rabbits: options.service, profiles: options.profiles,
      policy: options.policy ?? createRabbitActionPolicy(options.db), getPrincipal, limit });
  }
  if (options.warrens) registerRabbitWarrenRoutes(routes, { warrens: options.warrens, ...(options.relationships ? { relationships: options.relationships } : {}), rabbits: options.service, getPrincipal, limit });
  if (options.hatching) registerRabbitHatchRoutes(routes, { ...options.hatching, getPrincipal, limit });
  if (options.db && options.profiles && options.hatching && options.homePath) {
    const transfer = { db: options.db, profiles: options.profiles, drafts: options.hatching.drafts, homePath: options.homePath,
      getPrincipal: options.getPrincipal, limit, store: options.templateStore ?? null };
    registerRabbitTemplateFileRoutes(routes, transfer);
    registerRabbitTemplateLinkRoutes(routes, transfer);
  }
  routes.get("/api/rabbits/resolve-handle", async (context) => {
    const principal = getPrincipal(context);
    requireScope(principal, "rabbits.read");
    const handle = RabbitHandleSchema.safeParse((context.req.query("handle") ?? "").replace(/^@/, "").toLowerCase());
    if (!handle.success) throw new RabbitError("invalid_request");
    return json(context, await options.service.resolveHandle(principal.userId, handle.data));
  });
  routes.get("/api/rabbits/:rabbitId", async (context) => json(context, await get(getPrincipal(context), context.req.param("rabbitId"))));
  registerEmployeeMailboxes(routes, options.mailboxes, getPrincipal, limit);
  if (options.profiles) registerRabbitProfileRoutes(routes, { profiles: options.profiles, getPrincipal, limit });
  return routes;
}
