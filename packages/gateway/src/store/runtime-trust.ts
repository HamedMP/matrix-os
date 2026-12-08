import { join } from "node:path";
import { z } from "zod/v4";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { computeDistributionStatus, sandboxCapabilities, type DistributionStatus } from "../app-runtime/distribution-policy.js";
import { installRecordPath, STORE_COMMUNITY_TRUST } from "./community-installer.js";

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** An install record lists up to 2000 file hashes; anything larger is not one of ours. */
const MAX_INSTALL_RECORD_BYTES = 2 * 1024 * 1024;
const StoreRefSchema = z.object({ listingId: z.string().min(1).max(96), versionId: z.string().min(1).max(120) });
const ManifestProvenanceSchema = z.object({ slug: z.string(), installed_from: z.object({ store: StoreRefSchema }) });

/**
 * True when apps/<slug> is the app the Store installed: its manifest names a listing and version,
 * and the install record the Store keeps outside the app folder names the same ones. A manifest
 * that only claims Store provenance (no record, or a record for another listing) is not verified.
 */
export async function isVerifiedStoreInstall(homePath: string, slug: string): Promise<boolean> {
  if (!SAFE_SLUG.test(slug)) return false;
  const manifest = await readBoundedJsonFileWithIdentity(join(homePath, "apps", slug, "matrix.json"), MAX_APP_MANIFEST_BYTES);
  const claimed = ManifestProvenanceSchema.safeParse(manifest?.value);
  if (!claimed.success || claimed.data.slug !== slug) return false;
  const record = await readBoundedJsonFileWithIdentity(installRecordPath(homePath, slug), MAX_INSTALL_RECORD_BYTES);
  const recorded = StoreRefSchema.safeParse(record?.value);
  if (!recorded.success) return false;
  const store = claimed.data.installed_from.store;
  return recorded.data.listingId === store.listingId && recorded.data.versionId === store.versionId;
}

/**
 * The distribution decision for opening an installed app. A community app is gated or blocked
 * until the owner acknowledges it; for a verified Store install the owner already did, in the
 * install dialog that listed its version and access, so it opens. It stays in the community
 * tier: no first-party defaults, no app file access, only the grants written at install.
 * A manifest that claims any other tier is decided by that tier alone.
 */
export async function appDistributionStatus(homePath: string, slug: string, listingTrust: string | undefined): Promise<DistributionStatus> {
  const status = computeDistributionStatus(listingTrust, sandboxCapabilities());
  if (status === "installable") return status;
  // Installs made before the tier was stamped carry no tier at all.
  if (listingTrust !== undefined && listingTrust !== STORE_COMMUNITY_TRUST) return status;
  return (await isVerifiedStoreInstall(homePath, slug)) ? "installable" : status;
}
