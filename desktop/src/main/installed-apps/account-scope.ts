// Who an installed app belongs to: one Matrix account on one Matrix computer,
// on one platform. Runtime slots and app slugs recur across accounts, so
// neither alone may pick an install record or its browser storage.
import { createHash } from "node:crypto";

export const ACCOUNT_SCOPE_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface InstalledAppAccount {
  signedIn: boolean;
  platformHost: string;
  runtimeSlot: string;
  userId?: string;
}

/** SHA-256 of the signed-in account and computer; null while signed out. */
export function installedAppAccountScope(status: InstalledAppAccount): string | null {
  if (!status.signedIn || !status.userId) return null;
  return createHash("sha256")
    .update(JSON.stringify(["installed-app/v1", status.platformHost, status.userId, status.runtimeSlot]))
    .digest("hex");
}

/**
 * Persistent storage for one app of one account. Keyed by the full app
 * identity, not only the slug: a different app that later takes over a slug
 * must not inherit the previous app's local storage or IndexedDB.
 */
export function installedAppPartition(accountScope: string, appIdentity: string, slug: string): string {
  if (!ACCOUNT_SCOPE_PATTERN.test(accountScope)) throw new Error("invalid installed app account scope");
  if (!SAFE_SLUG.test(slug)) throw new Error("invalid installed app slug");
  const key = createHash("sha256")
    .update(JSON.stringify(["installed-app-partition/v1", accountScope, appIdentity]))
    .digest("hex");
  return `persist:installed-app-${key.slice(0, 32)}-${slug}`;
}
