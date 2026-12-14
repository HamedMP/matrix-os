import type { Hono } from "hono";
import type { AppOsCallName } from "@matrix-os/contracts/app-os";
import type { ExtraApiRoute } from "./openapi.js";
import type { PublicApiHandle } from "./routes.js";
import { clearOperationHandlers } from "./operation-handlers.js";
import { clearStreamSources } from "./streams.js";

/**
 * The gateway's public API, bound once at startup before route factories run.
 * Module state inside the gateway package, never `globalThis`.
 */
let bound: PublicApiHandle | null = null;

export function bindPublicApi(handle: PublicApiHandle): void {
  if (bound && bound !== handle) throw new Error("The public API is already bound");
  bound = handle;
}

/** For tests that build more than one gateway in one process. Also forgets registered operation handlers. */
export function unbindPublicApi(): void {
  void bound?.closeStreams();
  resetPublicApi();
}

/** Release only the registration that has finished draining its streams. */
export function releasePublicApi(handle: PublicApiHandle): void {
  if (bound === handle) resetPublicApi();
}

function resetPublicApi(): void {
  bound = null;
  clearOperationHandlers();
  clearStreamSources();
}

/**
 * Mounts a first-party REST path onto an operation (spec 2773 A6). The path and
 * `/api/v1/<operation>` share the input schema, output projection, body limit,
 * caller check and flag gate. Throws when the public API is not bound yet, so a
 * mount order mistake fails at startup, not on a request.
 */
export function defineApiRoute(app: Hono, operation: AppOsCallName, route: { method: ExtraApiRoute["method"]; path: string }): void {
  if (!bound) throw new Error("defineApiRoute called before the public API was bound");
  bound.defineApiRoute(app, operation, route);
}
