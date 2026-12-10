import type { MiddlewareHandler } from "hono";
import { readInstallCheckpoint } from "./staging.js";

/** What a refused request is told; My apps shows the same state as `pendingPublication`. */
export const PUBLICATION_PENDING = "publication_pending";

/**
 * Whether the app's last Store install or update is not settled yet: its checkpoint is still on
 * the computer (readable or not). Until the checkpoint is gone the release may be taken back
 * (the owner database has not said whether its tables committed, or a rollback has not finished),
 * so the app must not run and must not act for the owner: the code on disk may not match the
 * schema in the database. The same question My apps asks for `pendingPublication`.
 *
 * It fails closed: a checkpoint that cannot be read at all counts as pending. An identity that is
 * not a Store slug has no checkpoint.
 */
export async function isPublicationPending(homePath: string, slug: string): Promise<boolean> {
  try { return (await readInstallCheckpoint(homePath, slug)) !== null; }
  catch (error) {
    console.warn("[store] publication state not read", error instanceof Error ? error.name : "UnknownError");
    return true;
  }
}

const PENDING_PAGE = "<!doctype html><meta charset=\"utf-8\"><title>Still installing</title><p>This app is still being installed or updated. Try again in a moment.</p>";

/** Refuses an unsettled app's documents (a window opened before an update began holds a session). */
export function storePublicationGuard(homePath: string): MiddlewareHandler {
  return async (c, next) => {
    if (await isPublicationPending(homePath, c.req.param("slug") ?? "")) return c.html(PENDING_PAGE, 409, { "Cache-Control": "no-store" });
    await next();
  };
}
