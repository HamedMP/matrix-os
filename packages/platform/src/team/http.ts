/**
 * Shared HTTP helpers for WS-11 platform routes: generic error bodies, the
 * actor + flag preamble, and the one mapping from typed service errors to
 * status codes (spec 2789 §9 "Errors"). Services never throw a Response.
 */
import { CollaborationOrganizationIdSchema } from "@matrix-os/contracts";
import type { Context } from "hono";
import { z } from "zod/v4";
import { resolveValidatedActor, type ActorResolver } from "../organizations/actor.js";
import type { TeamOrgFlag, TeamOrgGate } from "./feature-gate.js";

export type TeamErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 503;

export function teamJson(c: Context, error: string, status: TeamErrorStatus) {
  c.header("Cache-Control", "no-store");
  return c.json({ error }, status);
}

export function noStore(c: Context) {
  c.header("Cache-Control", "private, no-store");
}

/** Typed failures that services raise; `mapTeamError` is the only place they become HTTP. */
export class TeamOrgError extends Error {
  constructor(
    readonly code: "not_found" | "forbidden" | "conflict" | "limit" | "invalid" | "gone" | "unavailable" | "rate_limited",
    readonly publicMessage: string,
  ) {
    super(code);
    this.name = "TeamOrgError";
  }
}

const STATUS_BY_CODE: Record<TeamOrgError["code"], TeamErrorStatus> = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  limit: 409,
  invalid: 422,
  gone: 410,
  unavailable: 503,
  rate_limited: 429,
};

export function mapTeamError(c: Context, scope: string, error: unknown) {
  if (error instanceof TeamOrgError) return teamJson(c, error.publicMessage, STATUS_BY_CODE[error.code]);
  console.warn(`[team] ${scope} failed`, error instanceof Error ? error.name : "UnknownError");
  return teamJson(c, "Organizations unavailable", 503);
}

/**
 * Resolves the signed-in actor, then the WS-11 gate. Returns the actor id or
 * the error response to send: 401 without an actor, 503 `unavailable` while
 * the gate is closed (program rule: a disabled gate is never a 404).
 */
export async function requireTeamActor(c: Context, options: {
  resolveActor: ActorResolver;
  gate: TeamOrgGate;
  /** The narrowest flag the route needs; its parents are checked too. */
  flag?: TeamOrgFlag;
}): Promise<string | Response> {
  const actorId = await resolveValidatedActor(c, options.resolveActor, "team");
  if (!actorId) return teamJson(c, "Unauthorized", 401);
  try {
    if (!(await options.gate.isEnabled(options.flag ?? "studio_v2_team_org", actorId))) return teamJson(c, "unavailable", 503);
  } catch (error: unknown) {
    console.warn("[team] feature gate failed", error instanceof Error ? error.name : "UnknownError");
    return teamJson(c, "unavailable", 503);
  }
  return actorId;
}

export function parseOrganizationId(c: Context): string | null {
  const parsed = CollaborationOrganizationIdSchema.safeParse(c.req.param("orgId"));
  return parsed.success ? parsed.data : null;
}

export async function parseTeamJson<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const parsed = schema.safeParse(await c.req.json());
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      console.warn("[team] request parsing failed", error instanceof Error ? error.name : "UnknownError");
    }
    return null;
  }
}
