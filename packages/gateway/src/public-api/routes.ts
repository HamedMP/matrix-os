import type { ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import type { PlacementInventory } from "@matrix-os/contracts/mission-placements";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  APP_OS_OPERATIONS, APP_OS_SCOPE_NAMES, appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsOperation, type AppOsOperationName,
} from "@matrix-os/contracts/app-os";
import { isPublicApiOperationName, type ApiAccessClaims } from "@matrix-os/contracts/public-api";
import { requiredAppOsScope, type AppOsScope } from "@matrix-os/contracts/app-os";
import { createPublicTerminalAdmission, type PublicTerminalAdmission } from "./terminal-socket.js";
import { createTokenCallAuditor, logAuditWriteFailure } from "./token-call-audit.js";
import { mountPublicStreams } from "./streams.js";
import type { ExternalActionLog } from "./external-action-log.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY } from "./token-auth.js";
import type { AppOsAuthorization } from "../app-os/authorize.js";
import type { createAppOsDispatch } from "../app-os/dispatch.js";
import type { AppOsOwnerResolver } from "../app-os/owner.js";
import type { RequestPrincipal } from "../request-principal.js";
import { publicApiError, publicApiFailureResponse } from "./errors.js";
import type { FeatureGate } from "./feature-gate.js";
import { buildOpenApiDocument, OPENAPI_PATH, PUBLIC_API_PREFIX, type ExtraApiRoute } from "./openapi.js";
import { capturePublicApiEvent, transportOf } from "./analytics.js";
import { OWNER_APP_BINDING } from "./operation-handlers.js";
import { VIEW_PREVIEW_DEADLINE_MS } from "../views/install.js";

export const PUBLIC_API_BODY_LIMIT_BYTES = 16 * 1024;
export const PUBLIC_API_DEFAULT_TIMEOUT_MS = 10_000;
/** Operations whose work legitimately takes longer (Codex P1: a Git clone ran on after the 10 s deadline answered). */
export const PUBLIC_API_OPERATION_TIMEOUTS: Readonly<Partial<Record<AppOsCallName, number>>> = Object.freeze({
  "views.install.preview": VIEW_PREVIEW_DEADLINE_MS,
});

/**
 * Who called. Owner sessions hold every scope. Token callers (spec 2773 K3)
 * carry their own scopes and computers, and every call they make is audited.
 */
export type PublicApiCaller =
  | { kind: "owner"; principal: RequestPrincipal }
  | { kind: "token"; principal: RequestPrincipal; claims: ApiAccessClaims };

/**
 * The dispatcher decides per app. An owner call runs as the owner, which
 * declares and holds every scope; only `kernel.submit` reads the app, and it
 * has no public binding.
 */
const OWNER_APP = Object.freeze({
  identity: "matrix-owner", name: "Owner", declared: [...APP_OS_SCOPE_NAMES], binding: OWNER_APP_BINDING,
});

export interface PublicApiDeps {
  dispatch: ReturnType<typeof createAppOsDispatch>;
  gate: FeatureGate;
  resolveOwner: AppOsOwnerResolver;
  bindWorkerReads?: (request: Request, caller: PublicApiCaller, operation: string, input: unknown) => ReadMissionGoalWorkers | undefined;
  bindPlacements?: (request: Request, caller: PublicApiCaller, operation: string) => ((signal: AbortSignal) => Promise<PlacementInventory>) | undefined;
  timeoutMs?: number;
  /** This computer's runtime slot, matched against a token's computers. */
  runtimeSlot?: string;
  /** The owner ids a token's subject must be one of. Empty: tokens are refused. */
  ownerIds?: readonly string[];
  /** The audit log; without it token calls answer `unavailable` (no unaudited outside call). */
  auditLog?: () => Promise<ExternalActionLog | null>;
}

const CALLER_KEY = "publicApiCaller";
const callerOf = (context: Context) => context.get(CALLER_KEY as never) as PublicApiCaller;

function requireCaller(resolveOwner: AppOsOwnerResolver, tokens: { allowed: boolean; ownerIds: readonly string[] }): MiddlewareHandler {
  return async (context, next) => {
    context.header("Cache-Control", "no-store");
    const claims = context.get(API_TOKEN_CLAIMS_CONTEXT_KEY as never) as ApiAccessClaims | undefined;
    if (claims) {
      // A token reaches only `/api/v1/<operation>`; first-party REST paths refuse it (spec 2773 security table).
      if (!tokens.allowed || !tokens.ownerIds.includes(claims.sub)) return context.json(appOsFailure("denied"), 401);
      context.set(CALLER_KEY as never, { kind: "token", principal: { userId: claims.sub, source: "api-token" }, claims } satisfies PublicApiCaller as never);
      await next();
      return;
    }
    const owner = resolveOwner(context);
    if (!owner.ok) {
      if (owner.status === 500) return publicApiError(context, "unavailable");
      return context.json(appOsFailure("denied"), owner.status);
    }
    context.set(CALLER_KEY as never, { kind: "owner", principal: owner.principal } satisfies PublicApiCaller as never);
    await next();
  };
}

function limitBody(maxSize: number): MiddlewareHandler {
  return bodyLimit({ maxSize, onError: (context) => publicApiError(context, "too_large") });
}

/** Operations that carry larger documents (Codex P1): the view-state envelope fits a 256 KiB document. */
export const PUBLIC_API_OPERATION_BODY_LIMITS: Readonly<Partial<Record<string, number>>> = Object.freeze({
  "views.state.patch": 300 * 1024,
  // Hatch's bounded 32 KiB draft payload plus its request envelope.
  "rabbits.drafts.create": 64 * 1024,
  "rabbits.drafts.update": 64 * 1024,
});

/** The body limit of the operation named in the path, applied before the body is read. */
function limitBodyByOperation(fallback: number): MiddlewareHandler {
  const limits = new Map(Object.entries(PUBLIC_API_OPERATION_BODY_LIMITS).map(([operation, max]) => [operation, limitBody(max!)]));
  const standard = limitBody(fallback);
  return (context, next) => (limits.get(context.req.param("operation") ?? "") ?? standard)(context, next);
}

async function readJson(context: Context): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const type = context.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
  const text = await context.req.text();
  if (text.length === 0) return { ok: true, value: {} };
  if (type !== "application/json") return { ok: false, response: publicApiError(context, "invalid_request") };
  try { return { ok: true, value: JSON.parse(text) as unknown }; }
  catch (error: unknown) {
    if (error instanceof Error && error.name === "BodyLimitError") return { ok: false, response: publicApiError(context, "too_large") };
    if (!(error instanceof SyntaxError)) console.warn("[public-api] body unreadable", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, response: publicApiError(context, "invalid_request") };
  }
}

async function withDeadline(
  work: (signal: AbortSignal) => Promise<AppOsCallReply>, timeoutMs: number, request: AbortSignal,
): Promise<AppOsCallReply> {
  if (request.aborted) return appOsFailure("unavailable");
  const controller = new AbortController();
  const signal = AbortSignal.any([request, controller.signal]);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cancelled = Promise.withResolvers<AppOsCallReply>();
  const onAbort = () => cancelled.resolve(appOsFailure("unavailable"));
  signal.addEventListener("abort", onAbort, { once: true });
  try { return await Promise.race([work(signal), cancelled.promise]); }
  finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** Validate, dispatch and project one call. Shared by `/api/v1/<op>` and `defineApiRoute` paths. */
export function createPublicCallRunner(
  deps: Pick<PublicApiDeps, "dispatch" | "timeoutMs" | "runtimeSlot" | "auditLog">,
  auditTokenCall = createTokenCallAuditor(deps),
) {
  const dispatch = async (caller: PublicApiCaller, operation: AppOsCallName, input: unknown, scope: AppOsScope, request: AbortSignal, read?: (signal: AbortSignal) => Promise<PlacementInventory>, workers?: ReadMissionGoalWorkers) => {
    const authorization: AppOsAuthorization = { ok: true, app: OWNER_APP, scope, input };
    try {
      return await withDeadline((signal) => deps.dispatch(operation, caller.principal, authorization, signal, read ? () => read(signal) : undefined, workers),
        deps.timeoutMs ?? PUBLIC_API_OPERATION_TIMEOUTS[operation] ?? PUBLIC_API_DEFAULT_TIMEOUT_MS, request);
    } catch (error: unknown) {
      console.warn("[public-api] call failed", { operation, name: error instanceof Error ? error.name : "UnknownError" });
      return appOsFailure("unavailable");
    }
  };
  return async (caller: PublicApiCaller, operation: AppOsCallName, rawInput: unknown, signal: AbortSignal, read?: (signal: AbortSignal) => Promise<PlacementInventory>, workers?: ReadMissionGoalWorkers): Promise<AppOsCallReply> => {
    const definition = APP_OS_OPERATIONS[operation];
    const parsed = definition.input.safeParse(rawInput);
    if (!parsed.success) return appOsFailure("invalid_request");
    const scope = requiredAppOsScope(operation, parsed.data);
    if (caller.kind === "owner") return dispatch(caller, operation, parsed.data, scope, signal, read, workers);

    const admission = await auditTokenCall(caller, operation, parsed.data, scope);
    if (!admission.ok) return admission;
    const { log, entry } = admission;
    let id: string;
    try { id = await log.record(entry, "pending"); }
    catch (error: unknown) {
      logAuditWriteFailure(error);
      return appOsFailure("unavailable");
    }
    const reply = await dispatch(caller, operation, parsed.data, scope, signal, read, workers);
    await log.settle(id, reply.ok ? "ok" : "error", reply.ok ? null : reply.error.code).catch((error: unknown) => {
      console.warn("[public-api] audit settle failed", error instanceof Error ? error.name : "UnknownError");
    });
    return reply;
  };
}

function reply(context: Context, result: AppOsCallReply, operation?: string): Response {
  if (operation) {
    const transport = transportOf(context.req.header("x-matrix-transport"));
    const caller = callerOf(context).kind;
    capturePublicApiEvent(!result.ok && result.error.code === "denied"
      ? { event: "public_api_denied", properties: { operation, transport, caller } }
      : { event: "public_api_call", properties: { operation, result: result.ok ? "ok" : result.error.code, transport, caller } });
  }
  if (!result.ok) return publicApiFailureResponse(context, result);
  return context.json(result, 200);
}

/** Gateway operations a public REST call may reach. */
function isGatewayCall(name: string): name is AppOsCallName {
  if (!isPublicApiOperationName(name)) return false;
  const operation: AppOsOperation = APP_OS_OPERATIONS[name as AppOsOperationName];
  return operation.kind === "call" && operation.target === "gateway";
}

export interface PublicApiHandle {
  routes: Hono;
  publicTerminal: PublicTerminalAdmission;
  /** Mount a first-party REST path onto an operation (spec 2773 A6). */
  defineApiRoute(app: Hono, operation: AppOsCallName, route: { method: ExtraApiRoute["method"]; path: string }): void;
  extraRoutes(): readonly ExtraApiRoute[];
  /** Ends every open stream (gateway shutdown). */
  closeStreams(): Promise<void>;
  /** Ends the open streams of revoked tokens. */
  closeTokenStreams(tokenIds: readonly string[]): void;
}

/**
 * `POST /api/v1/<operation>` and `GET /api/v1/openapi.json`, gated by
 * `studio_v2_api`. Order: gate, caller, body limit, JSON, schema, dispatch.
 */
export function createPublicApiRoutes(deps: PublicApiDeps): PublicApiHandle {
  const auditTokenCall = createTokenCallAuditor(deps);
  const publicTerminal = createPublicTerminalAdmission(deps, auditTokenCall);
  const run = createPublicCallRunner(deps, auditTokenCall);
  const extra: ExtraApiRoute[] = [];
  const routes = new Hono();
  const gate = deps.gate.require("studio_v2_api");

  const ownerIds = deps.ownerIds ?? [];
  routes.get("/openapi.json", gate, requireCaller(deps.resolveOwner, { allowed: true, ownerIds }), (context) =>
    context.json(buildOpenApiDocument({ server: "gateway", extraRoutes: extra })));

  const streams = mountPublicStreams(routes, {
    guards: [gate, requireCaller(deps.resolveOwner, { allowed: true, ownerIds })],
    callerOf, auditTokenCall,
  });

  /**
   * Codex P1 (spec E14): while the API is off, outside callers (tokens) get 503, but the owner's own
   * session may still read system.describe, so renderers learn the flags and show the disabled state.
   */
  const gateUnlessOwnerDescribe: MiddlewareHandler = (context, next) =>
    context.req.param("operation") === "system.describe" && !context.get(API_TOKEN_CLAIMS_CONTEXT_KEY as never)
      ? next() : gate(context, next);

  routes.post("/:operation", gateUnlessOwnerDescribe, requireCaller(deps.resolveOwner, { allowed: true, ownerIds }), limitBodyByOperation(PUBLIC_API_BODY_LIMIT_BYTES), async (context) => {
    const name = context.req.param("operation");
    if (!isGatewayCall(name)) return publicApiError(context, "not_found");
    const body = await readJson(context);
    if (!body.ok) return body.response;
    const caller = callerOf(context);
    return reply(context, await run(caller, name, body.value, context.req.raw.signal, deps.bindPlacements?.(context.req.raw, caller, name),
      deps.bindWorkerReads?.(context.req.raw, caller, name, body.value)), name);
  });

  return {
    routes, publicTerminal,
    extraRoutes: () => extra,
    closeStreams: () => streams.closeAll(),
    closeTokenStreams(tokenIds) {
      streams.closeTokenStreams(tokenIds);
      publicTerminal.closeTokenStreams(tokenIds);
    },
    defineApiRoute(app, operation, route) {
      if (!isGatewayCall(operation)) throw new Error(`defineApiRoute: ${operation} has no public gateway binding`);
      if (!route.path.startsWith("/api/") || route.path.startsWith(`${PUBLIC_API_PREFIX}/`)) {
        throw new Error(`defineApiRoute: ${route.path} must be an /api path outside ${PUBLIC_API_PREFIX}`);
      }
      extra.push({ operation, ...route });
      app.on(route.method.toUpperCase(), route.path, gate, requireCaller(deps.resolveOwner, { allowed: false, ownerIds }), limitBody(PUBLIC_API_BODY_LIMIT_BYTES), async (context) => {
        let input: unknown;
        if (route.method === "get") input = { ...context.req.query(), ...context.req.param() };
        else {
          const body = await readJson(context);
          if (!body.ok) return body.response;
          const params = context.req.param();
          input = body.value !== null && typeof body.value === "object" && !Array.isArray(body.value) && Object.keys(params).length > 0
            ? { ...body.value, ...params } : body.value;
        }
        return reply(context, await run(callerOf(context), operation, input, context.req.raw.signal), operation);
      });
    },
  };
}

export { OPENAPI_PATH, PUBLIC_API_PREFIX };
