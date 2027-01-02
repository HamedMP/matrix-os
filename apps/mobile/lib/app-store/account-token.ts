import type { RequestToken } from "@/lib/requests/http";

import { logAppStore } from "./storekit";

/** The Clerk user a session token names (its `sub`), or null when it can't be read. Not verified: the platform does that. */
export function sessionTokenUserId(token: string): string | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  // base64url without padding; atob may want both put back.
  const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as { sub?: unknown };
    return typeof claims.sub === "string" ? claims.sub : null;
  } catch (error: unknown) {
    logAppStore("session_token_unreadable", error);
    return null;
  }
}

/**
 * The session token for a read whose answer is kept under `userId`. Clerk's
 * getToken answers for whoever is signed in when it is called, and one read
 * can call it more than once: again when it is retried, and again when an
 * older platform needs a second request. Once another account is signed in
 * there is no token, so the read fails instead of keeping that account's
 * answer under this one.
 */
export function accountToken(token: RequestToken, userId: string): () => Promise<string | null> {
  return async () => {
    const current = typeof token === "string" ? token : await token();
    if (!current || sessionTokenUserId(current) === userId) return current;
    logAppStore("session_account_changed");
    return null;
  };
}
