/**
 * `/api/office/home/*` (owner REST, for Studio, the SDK and the CLI) and
 * `POST /api/bridge/office` (the sandboxed Docs and Sheets apps). Order of
 * checks: gate, configuration, owner, body limit, schema, budget, app access.
 * Every failure answers the generic body for one mapped code.
 */
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod/v4";
import {
  OFFICE_HOME_BRIDGE_MAX_IN_FLIGHT, OFFICE_HOME_ERROR_STATUS, OFFICE_HOME_IMPORT_MAX_BYTES, OFFICE_HOME_REQUEST_MAX_BYTES,
  OFFICE_HOME_ROUTES as R, OfficeBridgeRequestSchema, OfficeHomeImportRequestSchema, OfficeHomeListRequestSchema,
  OfficeHomePinRequestSchema, OfficeHomeRemoveRequestSchema, OfficeHomeTouchRequestSchema, OfficeThumbnailRequestSchema, officeHomeErrorBody,
  type OfficeApp, type OfficeBridgeInput, type OfficeHomeErrorCode, type OfficeSuiteApp,
} from "@matrix-os/contracts/office-home";
import { appFilesAllowed } from "../../app-files/access.js";
import { OfficeDeadline } from "../deadline.js";
import { OfficeHomeError, logOfficeHomeFailure, officeHomeErrorCodeFor } from "./errors.js";
import { officeHomeEnabled, readOfficeGate, type OfficeGateReader } from "./gate.js";
import type { OfficeHomeService } from "./service.js";
import { withinOfficeHomeDeadline } from "./request-deadline.js";
import { OFFICE_THUMBNAIL_TIMEOUT_MS } from "./thumbnail.js";

export interface OfficeHomeRouteOptions {
  /** Null without an owner database: every request answers `unavailable`. */
  service: OfficeHomeService | null;
  homePath: string | null | undefined;
  /** Every identity the owner is known by; rows are kept under the first. Empty fails closed. */
  ownerIds: readonly string[];
  /** The authenticated principal, or null. May throw when none can be resolved. */
  resolveOwner: (context: Context) => string | null;
  /** Read on every request; defaults to {@link officeHomeEnabled}. `unavailable` (or a throw) means the flag could not be read. */
  enabled?: OfficeGateReader;
  /** Bridge app access; defaults to the app file admission (first-party, `files` permission). */
  appAllowed?: (homePath: string, app: string) => Promise<boolean>;
}

function fail(context: Context, code: OfficeHomeErrorCode): Response {
  return context.json(officeHomeErrorBody(code), OFFICE_HOME_ERROR_STATUS[code]);
}

async function readJson(context: Context): Promise<{ ok: true; value: unknown } | { ok: false; code: OfficeHomeErrorCode }> {
  try { return { ok: true, value: await context.req.json() }; }
  catch (error: unknown) {
    if (error instanceof Error && error.name === "BodyLimitError") return { ok: false, code: "too_large" };
    if (!(error instanceof SyntaxError)) logOfficeHomeFailure("body", "invalid_request", error);
    return { ok: false, code: "invalid_request" };
  }
}

/**
 * `admitWhenOff`: the bridge lets the owner through with the gate off, so `home.enabled` can answer
 * the decision itself; every other bridge kind still answers `unavailable`.
 */
function createAdmission(options: OfficeHomeRouteOptions, admitWhenOff = false): MiddlewareHandler {
  const enabled = options.enabled ?? (() => officeHomeEnabled());
  return async (context, next) => {
    // A flag that could not be read is never an "off": nothing is served and nothing is decided.
    const state = await readOfficeGate(enabled);
    const on = state === "enabled";
    if (state === "unavailable" || (!on && !admitWhenOff)) return fail(context, "unavailable");
    // An off gate is a decision the owner may hear whether or not the home could serve.
    if (on && (!options.service || !options.homePath)) return fail(context, "unavailable");
    let owner: string | null;
    try { owner = options.resolveOwner(context); }
    catch (error: unknown) {
      console.warn("[office-home] principal unavailable", error instanceof Error ? error.name : "UnknownError");
      return fail(context, "forbidden");
    }
    if (!owner || !options.ownerIds.includes(owner)) return fail(context, "forbidden");
    context.set("officeHomeOwner" as never, options.ownerIds[0] as never);
    context.set("officeHomeOff" as never, !on as never);
    await next();
  };
}

function ownerOf(context: Context): string {
  return context.get("officeHomeOwner" as never) as string;
}

async function run(context: Context, operation: string, work: () => Promise<unknown>): Promise<Response> {
  try { return context.json(await work() as object, 200); }
  catch (error: unknown) {
    const code = officeHomeErrorCodeFor(error);
    logOfficeHomeFailure(operation, code, error);
    return fail(context, code);
  }
}

/** `/api/office/home/*`: mount at `OFFICE_HOME_BASE_PATH` behind the gateway auth middleware. */
export function createOfficeHomeRoutes(options: OfficeHomeRouteOptions): Hono {
  const routes = new Hono();
  const admission = createAdmission(options);
  const small = bodyLimit({ maxSize: OFFICE_HOME_REQUEST_MAX_BYTES, onError: (c) => fail(c, "too_large") });
  const large = bodyLimit({ maxSize: OFFICE_HOME_IMPORT_MAX_BYTES, onError: (c) => fail(c, "too_large") });

  function post<S extends z.ZodType>(route: string, limit: MiddlewareHandler, schema: S, handler: (service: OfficeHomeService, owner: string, input: z.output<S>) => Promise<unknown>): void {
    routes.post(route, admission, limit, async (context) => {
      const body = await readJson(context);
      if (!body.ok) return fail(context, body.code);
      const parsed = schema.safeParse(body.value);
      if (!parsed.success) return fail(context, "invalid_request");
      return run(context, route, () => handler(options.service as OfficeHomeService, ownerOf(context), parsed.data));
    });
  }

  post(R.list, small, OfficeHomeListRequestSchema, (s, owner, input) => s.list(owner, input));
  post(R.touch, small, OfficeHomeTouchRequestSchema, async (s, owner, input) => ({ item: await s.touch(owner, input) }));
  post(R.pin, small, OfficeHomePinRequestSchema, async (s, owner, input) => ({ item: await s.pin(owner, input) }));
  post(R.remove, small, OfficeHomeRemoveRequestSchema, (s, owner, input) => s.remove(owner, input));
  post(R.restore, small, OfficeHomeRemoveRequestSchema, async (s, owner, input) => ({ item: await s.restore(owner, input) }));
  post(R.import, large, OfficeHomeImportRequestSchema, (s, owner, input) => s.import(owner, input));
  post(R.thumbnail, small, OfficeThumbnailRequestSchema, (s, _owner, input) => s.thumbnail(input.path));
  return routes;
}

async function runBridge(service: OfficeHomeService, owner: string, app: OfficeApp, input: OfficeBridgeInput, deadline: OfficeDeadline): Promise<unknown> {
  switch (input.kind) {
    case "home.list": return service.list(owner, { app, view: input.view, source: input.source, cursor: input.cursor, limit: input.limit ?? 24 }, deadline);
    case "home.touch": return { item: await service.touch(owner, { app, path: input.path, source: input.source ?? "matrix_home", anchor: input.anchor, intent: input.intent, edited: input.edited, editedAt: input.editedAt }, deadline) };
    case "home.pin": return { item: await service.pin(owner, { app, id: input.id, pinned: input.pinned, baseRevision: input.baseRevision }, deadline) };
    case "home.remove": return service.remove(owner, { app, id: input.id, baseRevision: input.baseRevision, opId: input.opId }, deadline);
    case "home.restore": return { item: await service.restore(owner, { app, id: input.id, baseRevision: input.baseRevision }, deadline) };
    case "home.import": return service.import(owner, { app, entries: input.entries }, deadline);
    case "thumbnail": return service.thumbnail(input.path, deadline);
    default: {
      const unreachable: never = input;
      void unreachable;
      throw new OfficeHomeError("invalid_request");
    }
  }
}

/**
 * `POST /` of the office bridge, mounted at `OFFICE_HOME_BRIDGE_PATH`. The
 * host binds `app`; only Docs and Sheets with the app file admission may
 * call it, with at most {@link OFFICE_HOME_BRIDGE_MAX_IN_FLIGHT} requests in
 * flight per app.
 */
export function createOfficeHomeBridgeRoutes(options: OfficeHomeRouteOptions): Hono {
  const routes = new Hono();
  const admission = createAdmission(options, true);
  const appAllowed = options.appAllowed ?? appFilesAllowed;
  // One entry per office app (at most four), so the map is bounded by the schema.
  const inFlight = new Map<OfficeSuiteApp, number>();
  routes.post("/", admission, bodyLimit({ maxSize: OFFICE_HOME_IMPORT_MAX_BYTES, onError: (c) => fail(c, "too_large") }), async (context) => {
    const body = await readJson(context);
    if (!body.ok) return fail(context, body.code);
    const app = (body.value as { app?: unknown } | null)?.app;
    if (typeof app === "string" && !["docs", "sheets", "calendar", "mail"].includes(app)) return fail(context, "forbidden");
    const parsed = OfficeBridgeRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(context, (app === "calendar" || app === "mail") ? "forbidden" : "invalid_request");
    const { app: officeApp, input } = parsed.data;
    if (context.get("officeHomeOff" as never)) {
      return input.kind === "home.enabled" ? context.json({ enabled: false }, 200) : fail(context, "unavailable");
    }
    if (input.kind !== "home.import" && JSON.stringify(body.value).length > OFFICE_HOME_REQUEST_MAX_BYTES) return fail(context, "too_large");
    const current = inFlight.get(officeApp) ?? 0;
    if (current >= OFFICE_HOME_BRIDGE_MAX_IN_FLIGHT) return fail(context, "unavailable");
    inFlight.set(officeApp, current + 1);
    try {
      return await run(context, input.kind, async () => {
        // Admission already checked the gate and the owner; the flag is all this kind reveals.
        if (input.kind === "home.enabled") return { enabled: true };
        const service = options.service as OfficeHomeService;
        // Every kind runs under one deadline that starts before the manifest admission and
        // covers the service call, so a stalled request always gives its slot back.
        const deadline = input.kind === "home.list" ? service.listDeadline()
          : input.kind === "thumbnail" ? OfficeDeadline.after(OFFICE_THUMBNAIL_TIMEOUT_MS) : service.writeDeadline();
        if (!(await withinOfficeHomeDeadline(deadline, () => appAllowed(options.homePath as string, officeApp)))) throw new OfficeHomeError("forbidden");
        return runBridge(service, ownerOf(context), officeApp as OfficeApp, input, deadline);
      });
    } finally {
      inFlight.set(officeApp, (inFlight.get(officeApp) ?? 1) - 1);
    }
  });
  return routes;
}
