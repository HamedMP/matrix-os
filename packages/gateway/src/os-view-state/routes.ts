import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  LegacyDesktopImportSchema,
  PatchOsViewStateRequestSchema,
  PatchOsViewStateWithExtrasRequestSchema,
  type LegacyDesktopImport,
  type OsViewStateResponse,
  type OsViewStateWithExtrasResponse,
  type PatchOsViewStateRequest,
  type PatchOsViewStateWithExtrasRequest,
} from "@matrix-os/contracts";
import { isRequestPrincipalError, mapRequestPrincipalError } from "../request-principal.js";
import { DesktopExtrasLimitError, OsViewStateConflictError } from "./repository.js";
import { ws9FeatureEnabled } from "./ws9-feature-gate.js";

const OS_VIEW_STATE_BODY_LIMIT = 256 * 1024;

export interface OsViewStateRouteRepository {
  getOrCreate(ownerId: string): Promise<OsViewStateResponse>;
  importLegacyDesktop(ownerId: string, input: LegacyDesktopImport): Promise<OsViewStateResponse>;
  patch(ownerId: string, request: PatchOsViewStateRequest): Promise<OsViewStateResponse>;
  getOrCreateWithExtras?(ownerId: string): Promise<OsViewStateWithExtrasResponse>;
  patchWithExtras?(ownerId: string, request: PatchOsViewStateWithExtrasRequest): Promise<OsViewStateWithExtrasResponse>;
}

function hasDesktopExtras(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const patch = (body as { patch?: unknown }).patch;
  return typeof patch === "object" && patch !== null && Object.prototype.hasOwnProperty.call(patch, "desktopExtras");
}

export function createOsViewStateRoutes(deps: {
  repository: OsViewStateRouteRepository;
  getOwnerId: (context: Context) => string;
  onChanged?: (ownerId: string, state: OsViewStateResponse) => void;
  /** WS-9 `studio_v2_ws9` gate; off answers `503 unavailable` for extras only. */
  desktopExtrasEnabled?: () => boolean | Promise<boolean>;
}): Hono {
  const extrasEnabled = deps.desktopExtrasEnabled ?? (() => ws9FeatureEnabled());
  const app = new Hono();
  const writeBodyLimit = bodyLimit({
    maxSize: OS_VIEW_STATE_BODY_LIMIT,
    onError: (context) => context.json({ error: "Request body too large" }, 413),
  });

  function ownerId(context: Context): string {
    const value = deps.getOwnerId(context);
    if (!value) throw new Error("missing owner");
    return value;
  }

  function handleError(context: Context, error: unknown) {
    if (isRequestPrincipalError(error)) {
      const mapped = mapRequestPrincipalError(error, "OS-view state request failed");
      if (mapped.log) console.error("[os-view-state] Request principal misconfigured:", error.name);
      return context.json(mapped.body, mapped.status);
    }
    if (error instanceof DesktopExtrasLimitError) {
      return context.json({ error: "Too many desktop items" }, 400);
    }
    if (error instanceof OsViewStateConflictError) {
      return context.json({ error: "os_view_state_conflict", latestRevision: error.latestRevision }, 409);
    }
    if (error instanceof Error && error.message === "missing owner") {
      return context.json({ error: "Unauthorized" }, 401);
    }
    if (error instanceof Error && error.name === "BodyLimitError") {
      return context.json({ error: "Request body too large" }, 413);
    }
    console.error("[os-view-state] Request failed:", error instanceof Error ? error.name : "UnknownError");
    return context.json({ error: "OS-view state request failed" }, 500);
  }

  function changed(ownerId: string, state: OsViewStateResponse): OsViewStateResponse {
    try {
      deps.onChanged?.(ownerId, state);
    } catch (error: unknown) {
      console.warn("[os-view-state] Change notification failed:", error instanceof Error ? error.name : "UnknownError");
    }
    return state;
  }

  app.get("/", async (context) => {
    try {
      if (context.req.query("include") === "desktopExtras") {
        if (!(await extrasEnabled()) || !deps.repository.getOrCreateWithExtras) {
          return context.json({ error: "unavailable" }, 503);
        }
        return context.json(await deps.repository.getOrCreateWithExtras(ownerId(context)));
      }
      return context.json(await deps.repository.getOrCreate(ownerId(context)));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  app.post("/import-legacy-desktop", writeBodyLimit, async (context) => {
    try {
      const parsed = LegacyDesktopImportSchema.safeParse(await context.req.json());
      if (!parsed.success) return context.json({ error: "Invalid legacy Desktop import" }, 400);
      const owner = ownerId(context);
      return context.json(changed(owner, await deps.repository.importLegacyDesktop(owner, parsed.data)));
    } catch (error: unknown) {
      if (error instanceof SyntaxError) {
        return context.json({ error: "Invalid legacy Desktop import" }, 400);
      }
      return handleError(context, error);
    }
  });

  app.patch("/", writeBodyLimit, async (context) => {
    try {
      const body: unknown = await context.req.json();
      if (hasDesktopExtras(body) || context.req.query("include") === "desktopExtras") {
        if (!(await extrasEnabled()) || !deps.repository.patchWithExtras) {
          return context.json({ error: "unavailable" }, 503);
        }
        const parsedWithExtras = PatchOsViewStateWithExtrasRequestSchema.safeParse(body);
        if (!parsedWithExtras.success) return context.json({ error: "Invalid OS-view state mutation" }, 400);
        const owner = ownerId(context);
        const state = await deps.repository.patchWithExtras(owner, parsedWithExtras.data);
        changed(owner, state);
        return context.json(state);
      }
      const parsed = PatchOsViewStateRequestSchema.safeParse(body);
      if (!parsed.success) return context.json({ error: "Invalid OS-view state mutation" }, 400);
      const owner = ownerId(context);
      return context.json(changed(owner, await deps.repository.patch(owner, parsed.data)));
    } catch (error: unknown) {
      if (error instanceof SyntaxError) {
        return context.json({ error: "Invalid OS-view state mutation" }, 400);
      }
      return handleError(context, error);
    }
  });

  return app;
}
