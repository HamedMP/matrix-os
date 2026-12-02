import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  APP_OS_CALLS_IN_FLIGHT, APP_OS_CALLS_IN_FLIGHT_PER_APP, APP_OS_CALLS_PER_MINUTE, APP_OS_DESCRIBE_OPERATION,
  APP_OS_GATEWAY_TIMEOUT_MS, APP_OS_OPERATIONS, AppOsCallRequestSchema, MAX_APP_OS_CALL_REPLY_BYTES, MAX_APP_OS_CALL_REQUEST_BYTES,
  appOsFailure, isAppOsOperationName, type AppOsCallName, type AppOsCallReply, type AppOsCallRequest, type AppOsFailure,
  type AppOsOperationName,
} from "@matrix-os/contracts/app-os";
import { createAppFileAdmission, type AppFileAdmission } from "../app-files/admission.js";
import type { RequestPrincipal } from "../request-principal.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { describeAppOs, type AppOsAuthorization, type AppOsAuthorizeDeps } from "./authorize.js";
import type { createAppOsDispatch } from "./dispatch.js";
import type { AppOsOwnerResolver } from "./owner.js";

const PRINCIPAL_KEY = "appOsOwner";
const DescribeInput = z.strictObject({}).optional();

/** One budget for the call and grant routes, so grant requests cannot add to the overall in-flight limit. */
export function createAppOsAdmission(): AppFileAdmission {
  return createAppFileAdmission({
    perAppRatePerMinute: APP_OS_CALLS_PER_MINUTE, perAppMaxInFlight: APP_OS_CALLS_IN_FLIGHT_PER_APP,
    globalRatePerMinute: Number.POSITIVE_INFINITY, globalMaxInFlight: APP_OS_CALLS_IN_FLIGHT, now: () => Date.now(),
  });
}

/** Only identity (401, 403), body size (413) and a misconfigured gateway (500) use HTTP status. */
export function requireAppOsOwner(resolveOwner: AppOsOwnerResolver): MiddlewareHandler {
  return async (context, next) => {
    context.header("Cache-Control", "no-store");
    const owner = resolveOwner(context);
    if (!owner.ok) return context.json(appOsFailure(owner.status === 500 ? "unavailable" : "denied"), owner.status);
    context.set(PRINCIPAL_KEY, owner.principal);
    await next();
  };
}

export function appOsBodyLimit(maxSize: number): MiddlewareHandler {
  return bodyLimit({ maxSize, onError: context => context.json(appOsFailure("too_large"), 413) });
}

/** The parsed body, `invalid_request`, or the 413 reply of a body that only proved too large while read. */
export async function readAppOsBody<T>(context: Context, schema: z.ZodType<T>): Promise<{ data: T } | { response: Response }> {
  let body: unknown;
  try { body = await context.req.json(); }
  catch (error: unknown) {
    if (error instanceof Error && error.name === "BodyLimitError") return { response: context.json(appOsFailure("too_large"), 413) };
    if (!(error instanceof SyntaxError)) console.warn("[app-os] body unreadable", error instanceof Error ? error.name : "UnknownError");
    return { response: context.json(appOsFailure("invalid_request")) };
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? { data: parsed.data } : { response: context.json(appOsFailure("invalid_request")) };
}

export interface AppOsCallRouteOptions {
  deps: AppOsAuthorizeDeps;
  authorize(app: string, operation: string, input: unknown, installation: string): Promise<AppOsAuthorization | AppOsFailure>;
  dispatch: ReturnType<typeof createAppOsDispatch>;
  /** Whether this gateway can run the operation at all. */
  served(operation: AppOsOperationName): boolean;
  resolveOwner: AppOsOwnerResolver;
  admission: AppFileAdmission;
  isClosed(): boolean;
  timeoutMs?: number;
}

/** Resolves with the work, or with `unavailable` at the deadline while the work keeps its admission slots. */
async function withDeadline(work: Promise<AppOsCallReply>, timeoutMs: number): Promise<AppOsCallReply> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<AppOsCallReply>(resolve => { timer = setTimeout(() => resolve(appOsFailure("unavailable")), timeoutMs); });
  try { return await Promise.race([work, deadline]); }
  finally { clearTimeout(timer); }
}

/** `POST /` at `APP_OS_CALL_PATH`. Order: owner, body limit, admission, schema, authorization, dispatch. */
export function createAppOsCallRoutes(options: AppOsCallRouteOptions): Hono {
  const routes = new Hono();

  async function run(principal: RequestPrincipal, { app, operation, input, installation }: AppOsCallRequest): Promise<AppOsCallReply> {
    try {
      if (operation === APP_OS_DESCRIBE_OPERATION) {
        if (!DescribeInput.safeParse(input).success) return appOsFailure("invalid_request");
        const description = await describeAppOs(options.deps, app, options.served);
        // A host may ask before it knows the installation. One that names it is held to it.
        if (installation !== undefined && description.installation !== undefined
          && !timingSafeStringEquals(installation, description.installation)) return appOsFailure("conflict");
        return { ok: true, result: description };
      }
      if (isAppOsOperationName(operation) && APP_OS_OPERATIONS[operation].kind !== "call") return appOsFailure("invalid_request");
      // The request schema requires it here.
      if (installation === undefined) return appOsFailure("invalid_request");
      const authorization = await options.authorize(app, operation, input, installation);
      if (!authorization.ok) return authorization;
      // `authorize` accepts registered operations only, and streams were refused above.
      return await options.dispatch(operation as AppOsCallName, principal, authorization);
    } catch (error: unknown) {
      console.warn("[app-os] call failed", { operation, name: error instanceof Error ? error.name : "UnknownError" });
      return appOsFailure("unavailable");
    }
  }

  routes.post("/", requireAppOsOwner(options.resolveOwner), appOsBodyLimit(MAX_APP_OS_CALL_REQUEST_BYTES), async context => {
    if (options.isClosed()) return context.json(appOsFailure("unavailable"));
    const leave = options.admission.enter();
    if (!leave) return context.json(appOsFailure("busy"));
    let work: Promise<AppOsCallReply> | undefined;
    try {
      const body = await readAppOsBody<AppOsCallRequest>(context, AppOsCallRequestSchema);
      if ("response" in body) return body.response;
      const release = options.admission.admitApp(body.data.app);
      if (!release) return context.json(appOsFailure("busy"));
      work = run(context.get(PRINCIPAL_KEY as never) as RequestPrincipal, body.data).finally(() => { release(); leave(); });
      const text = JSON.stringify(await withDeadline(work, options.timeoutMs ?? APP_OS_GATEWAY_TIMEOUT_MS));
      if (Buffer.byteLength(text) > MAX_APP_OS_CALL_REPLY_BYTES) return context.json(appOsFailure("too_large"));
      return context.body(text, 200, { "content-type": "application/json" });
    } finally {
      // Started work gives the slot back itself, when it really ends.
      if (!work) leave();
    }
  });
  return routes;
}
