import type { MiddlewareHandler } from "hono";
import { checkpointChangeMark, checkpointChangedSince, readInstallCheckpoint } from "./staging.js";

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

/**
 * Refuses an unsettled app's documents (a window opened before an update began holds a session).
 *
 * Asked twice. Before the request goes on, and again once its answer exists: the request waits
 * on the filesystem in between, and an update can move its release into place during that wait.
 * The second time it also asks whether the app's checkpoint appeared or went since the request
 * came in (checkpointChangedSince): a release that was published and settled, kept or taken
 * back, inside that time has no checkpoint left to find, and what was read may be either version.
 * A static document's file is open by then (serveStaticFileWithin), so nothing published after
 * the second answer can be in the response. A refused answer is dropped unread.
 */
export function storePublicationGuard(homePath: string): MiddlewareHandler {
  return async (c, next) => {
    const slug = c.req.param("slug") ?? "";
    const refuse = () => c.html(PENDING_PAGE, 409, { "Cache-Control": "no-store" });
    const mark = checkpointChangeMark();
    if (await isPublicationPending(homePath, slug)) return refuse();
    await next();
    if (!checkpointChangedSince(homePath, slug, mark) && !await isPublicationPending(homePath, slug)) return;
    // Closes the file (or the upstream) the answer was reading from.
    await c.res.body?.cancel().catch((error: unknown) => console.warn("[store] refused app response not closed", error instanceof Error ? error.name : "UnknownError"));
    // Cleared first: a response set over another one keeps that one's headers.
    c.res = undefined;
    c.res = refuse();
  };
}
