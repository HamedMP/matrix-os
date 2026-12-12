/**
 * The one platform helper that turns an injected `resolveActor` into a
 * validated Clerk actor id (spec 2789 §9). An authentication failure is
 * logged by name only and reads as "no actor", never as an error response.
 */
import { CollaborationActorIdSchema } from "@matrix-os/contracts";
import type { Context } from "hono";

export type ActorResolver<C extends Context = Context> = (c: C) => Promise<string | null>;

export async function resolveValidatedActor<C extends Context>(
  c: C,
  resolveActor: ActorResolver<C>,
  logScope = "organizations",
): Promise<string | null> {
  try {
    const parsed = CollaborationActorIdSchema.safeParse(await resolveActor(c));
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    console.warn(`[${logScope}] actor authentication failed`, error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
