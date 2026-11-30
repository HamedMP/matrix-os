/**
 * Route plumbing shared by the owner and member factory routes: body limits,
 * Zod validation of params, queries and bodies, the caller, and one error
 * mapper that turns typed errors into `{ error: { code } }` with no details.
 */
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod/v4";
import { FACTORY_LIMITS, FactoryError, factoryErrorBody, type FactoryErrorCode } from "@matrix-os/contracts/factory";
import type { FactoryCaller } from "./types.js";

export const CALLER_KEY = "factoryCaller";

export function limit(maxSize: number = FACTORY_LIMITS.defaultBodyLimitBytes): MiddlewareHandler {
  return bodyLimit({ maxSize, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) });
}

export function fail(code: FactoryErrorCode, status: number): never {
  throw new FactoryError(code, status);
}

export async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) fail("invalid_request", 400);
    throw error;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) fail("invalid_request", 400);
  return parsed.data;
}

export function params<T>(c: Context, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(c.req.param());
  if (!parsed.success) fail("not_found", 404);
  return parsed.data;
}

export function query<T>(c: Context, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) fail("invalid_request", 400);
  return parsed.data;
}

export function caller(c: Context): FactoryCaller {
  const value = c.get(CALLER_KEY as never) as FactoryCaller | undefined;
  if (!value) fail("forbidden", 401);
  return value;
}

export function requireOwner(c: Context): FactoryCaller {
  const current = caller(c);
  if (!current.owner) fail("owner_only", 403);
  return current;
}

/** Map anything thrown in a factory route to a stable code; unknown errors are logged and answer 500. */
export function mapRouteError(c: Context, error: unknown, log: (message: string, error?: unknown) => void): Response {
  if (error instanceof FactoryError) return c.json(factoryErrorBody(error.code), error.status as ContentfulStatusCode);
  log("factory route failed", error);
  return c.json(factoryErrorBody("internal_error"), 500);
}

/** Store and engine codes → HTTP status for errors raised without one. */
export function statusFor(code: FactoryErrorCode): number {
  if (code === "not_found" || code === "version_not_found") return 404;
  if (code === "forbidden" || code === "owner_only" || code === "not_a_member") return 403;
  if (code === "payload_too_large") return 413;
  if (code === "invalid_request" || code === "invalid_factory_file" || code === "invalid_role_file" || code === "stage_not_available") return 400;
  return 409;
}
