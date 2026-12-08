import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  APP_OS_OPERATIONS, APP_OS_SCOPE_NAMES, appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsOperation, type AppOsOperationName,
} from "@matrix-os/contracts/app-os";
import { isPublicApiOperationName } from "@matrix-os/contracts/public-api";
import type { AppOsAuthorization } from "../app-os/authorize.js";
import type { createAppOsDispatch } from "../app-os/dispatch.js";
import type { AppOsOwnerResolver } from "../app-os/owner.js";
import type { RequestPrincipal } from "../request-principal.js";
import { publicApiError, publicApiFailureResponse } from "./errors.js";
import type { FeatureGate } from "./feature-gate.js";
import { buildOpenApiDocument, OPENAPI_PATH, PUBLIC_API_PREFIX, type ExtraApiRoute } from "./openapi.js";

export const PUBLIC_API_BODY_LIMIT_BYTES = 16 * 1024;
export const PUBLIC_API_DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Who called. Owner sessions hold every scope. Token callers arrive in A3
 * (spec 2773 K3) and carry their own scopes and computers.
 */
export type PublicApiCaller = { kind: "owner"; principal: RequestPrincipal };

/**
 * The dispatcher decides per app. An owner call runs as the owner, which
 * declares and holds every scope; only `kernel.submit` reads the app, and it
 * has no public binding.
 */
const OWNER_APP = Object.freeze({
  identity: "matrix-owner", name: "Owner", declared: [...APP_OS_SCOPE_NAMES], binding: "owner",
});

export interface PublicApiDeps {
  dispatch: ReturnType<typeof createAppOsDispatch>;
  gate: FeatureGate;
  resolveOwner: AppOsOwnerResolver;
  timeoutMs?: number;
}

const CALLER_KEY = "publicApiCaller";
const callerOf = (context: Context) => context.get(CALLER_KEY as never) as PublicApiCaller;

function requireCaller(resolveOwner: AppOsOwnerResolver): MiddlewareHandler {
  return async (context, next) => {
    context.header("Cache-Control", "no-store");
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

async function withDeadline(work: Promise<AppOsCallReply>, timeoutMs: number): Promise<AppOsCallReply> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<AppOsCallReply>((resolve) => { timer = setTimeout(() => resolve(appOsFailure("unavailable")), timeoutMs); });
  try { return await Promise.race([work, deadline]); }
  finally { clearTimeout(timer); }
}

/** Validate, dispatch and project one call. Shared by `/api/v1/<op>` and `defineApiRoute` paths. */
export function createPublicCallRunner(deps: Pick<PublicApiDeps, "dispatch" | "timeoutMs">) {
  return async (caller: PublicApiCaller, operation: AppOsCallName, rawInput: unknown): Promise<AppOsCallReply> => {
    const definition = APP_OS_OPERATIONS[operation];
    const parsed = definition.input.safeParse(rawInput);
    if (!parsed.success) return appOsFailure("invalid_request");
    const scope = definition.scope ?? "system.read";
    const authorization: AppOsAuthorization = { ok: true, app: OWNER_APP, scope, input: parsed.data };
    try {
      return await withDeadline(deps.dispatch(operation, caller.principal, authorization), deps.timeoutMs ?? PUBLIC_API_DEFAULT_TIMEOUT_MS);
    } catch (error: unknown) {
      console.warn("[public-api] call failed", { operation, name: error instanceof Error ? error.name : "UnknownError" });
      return appOsFailure("unavailable");
    }
  };
}

function reply(context: Context, result: AppOsCallReply): Response {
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
  /** Mount a first-party REST path onto an operation (spec 2773 A6). */
  defineApiRoute(app: Hono, operation: AppOsCallName, route: { method: ExtraApiRoute["method"]; path: string }): void;
  extraRoutes(): readonly ExtraApiRoute[];
}

/**
 * `POST /api/v1/<operation>` and `GET /api/v1/openapi.json`, gated by
 * `studio_v2_api`. Order: gate, caller, body limit, JSON, schema, dispatch.
 */
export function createPublicApiRoutes(deps: PublicApiDeps): PublicApiHandle {
  const run = createPublicCallRunner(deps);
  const extra: ExtraApiRoute[] = [];
  const routes = new Hono();
  const gate = deps.gate.require("studio_v2_api");

  routes.get("/openapi.json", gate, requireCaller(deps.resolveOwner), (context) =>
    context.json(buildOpenApiDocument({ server: "gateway", extraRoutes: extra })));

  routes.post("/:operation", gate, requireCaller(deps.resolveOwner), limitBody(PUBLIC_API_BODY_LIMIT_BYTES), async (context) => {
    const name = context.req.param("operation");
    if (!isGatewayCall(name)) return publicApiError(context, "not_found");
    const body = await readJson(context);
    if (!body.ok) return body.response;
    return reply(context, await run(callerOf(context), name, body.value));
  });

  return {
    routes,
    extraRoutes: () => extra,
    defineApiRoute(app, operation, route) {
      if (!isGatewayCall(operation)) throw new Error(`defineApiRoute: ${operation} has no public gateway binding`);
      if (!route.path.startsWith("/api/") || route.path.startsWith(`${PUBLIC_API_PREFIX}/`)) {
        throw new Error(`defineApiRoute: ${route.path} must be an /api path outside ${PUBLIC_API_PREFIX}`);
      }
      extra.push({ operation, ...route });
      app.on(route.method.toUpperCase(), route.path, gate, requireCaller(deps.resolveOwner), limitBody(PUBLIC_API_BODY_LIMIT_BYTES), async (context) => {
        let input: unknown;
        if (route.method === "get") input = { ...context.req.query(), ...context.req.param() };
        else {
          const body = await readJson(context);
          if (!body.ok) return body.response;
          const params = context.req.param();
          input = body.value !== null && typeof body.value === "object" && !Array.isArray(body.value) && Object.keys(params).length > 0
            ? { ...body.value, ...params } : body.value;
        }
        return reply(context, await run(callerOf(context), operation, input));
      });
    },
  };
}

export { OPENAPI_PATH, PUBLIC_API_PREFIX };
