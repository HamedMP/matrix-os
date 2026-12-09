/**
 * Step-up for destructive org actions (spec 2789 §9: handover needs a sign-in within 10 minutes).
 * Reads Clerk's `fva` claim (minutes since first-factor verification) from the same request's session
 * token and requires it to belong to the acting user. No Clerk token, no claim, or another user: refused.
 */
import type { Context } from "hono";
import type { ClerkAuth } from "../clerk-auth.js";

export const STEP_UP_MAX_AGE_MINUTES = 10;

export type StepUpResolver = (c: Context, actorId: string) => Promise<boolean>;

export function createClerkStepUpResolver(clerkAuth: Pick<ClerkAuth, "extractToken" | "verify">, maxAgeMinutes = STEP_UP_MAX_AGE_MINUTES): StepUpResolver {
  return async (c, actorId) => {
    const token = clerkAuth.extractToken(c.req.header("authorization"), c.req.header("cookie"));
    if (!token) return false;
    const result = await clerkAuth.verify(token);
    return result.authenticated && result.userId === actorId
      && result.firstFactorAgeMinutes !== undefined && result.firstFactorAgeMinutes <= maxAgeMinutes;
  };
}
