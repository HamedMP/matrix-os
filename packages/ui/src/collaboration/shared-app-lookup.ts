import { CollaborativeAppDirectoryItemSchema, type CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { CollaborationDirectError } from "./direct-client.js";
import { CollaborationHttpError } from "./client.js";

type LookupApi = { get(path: string): Promise<unknown> };

export async function readSharedAppDisplay(api: LookupApi, path: string): Promise<unknown> {
  const separator = path.includes("?") ? "&" : "?";
  try {
    return await api.get(`${path}${separator}fields=display-status`);
  } catch (error: unknown) {
    if (!(error instanceof CollaborationHttpError) || error.status !== 422) throw error;
    return api.get(`${path}${separator}fields=display`);
  }
}

/**
 * One shared app by scope, from the member's current directory (metadata only), with the owner's
 * app name and icon (`fields=display`, ENG-490) so a link-opened window matches the launcher.
 * Resolves `null` when the platform says the scope is not shared with this
 * member; every other failure rejects so callers can offer a retry instead of
 * claiming "not shared". Opening still re-checks membership at launch.
 */
export async function lookupSharedApp(api: LookupApi, scopeId: string): Promise<CollaborativeAppDirectoryItem | null> {
  try {
    return CollaborativeAppDirectoryItemSchema.parse(await readSharedAppDisplay(api, `/api/collaboration/shared-apps/${encodeURIComponent(scopeId)}`));
  } catch (error: unknown) {
    if (error instanceof CollaborationHttpError && error.status === 404) return null;
    if (error instanceof CollaborationDirectError && error.code === "not_found") return null;
    throw error;
  }
}
