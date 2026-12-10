import { createHash } from "node:crypto";
import { storeScopeSet } from "@matrix-os/contracts/store";

/**
 * Identifies the scope set a release declares, as the platform computes it (`storeScopeDigest` in
 * packages/platform/src/store/org-store.ts): SHA-256 over the sorted, de-duplicated
 * `service.action` list. tests/platform/store/starter-gate-digest.test.ts holds the two together.
 */
export function storeScopesDigest(capabilities: readonly { id: string; actions: readonly string[] }[]): string {
  return createHash("sha256").update(`matrix-store-scopes/1\0${JSON.stringify(storeScopeSet(capabilities))}`).digest("hex");
}

/**
 * What a Made by Matrix install names when it asks for the org's answer: the release the
 * platform's seed stores for the starter (`<listing id>@<version>`), and the digest of the scope
 * set this computer's bundled catalog declares for it, which is what the install grants from. The
 * platform refuses when its stored release declares another set, so an org's answer is never
 * about less access than the computer is about to grant.
 */
export function starterRelease(listing: { id: string; version: string; worksWith: readonly { id: string; actions: readonly string[] }[] }): { versionId: string; scopesDigest: string } {
  return { versionId: `${listing.id}@${listing.version}`, scopesDigest: storeScopesDigest(listing.worksWith) };
}
