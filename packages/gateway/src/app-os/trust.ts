import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { AppIdentitySchema } from "@matrix-os/contracts";
import { AppOsScopeSchema, type AppOsScope } from "@matrix-os/contracts/app-os";
import { listUniqueAppManifests, MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { AppManifestSchema, type AppManifest } from "../app-runtime/manifest-schema.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";

const MAX_APP_NAME_CHARS = 256;

function hasImportedProvenance(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (Object.hasOwn(value, "installed_from") || Object.hasOwn(value, "forked_from"));
}

export interface ResolvedApp { manifest: AppManifest; relativePath: string; appDir: string; imported: boolean }

/** The single installed app the identity names, re-read from its manifest; null when absent or ambiguous. */
export async function resolveInstalledApp(homePath: string, app: string): Promise<ResolvedApp | null> {
  const manifests = await listUniqueAppManifests(join(homePath, "apps"));
  const candidates = manifests.filter(candidate => candidate.relativePath === app || candidate.slug === app);
  const matches: ResolvedApp[] = [];
  for (const candidate of candidates) {
    // The index is bounded and briefly cached for discovery. Authorization
    // always re-reads the exact manifest so a trust downgrade takes effect
    // before a provider action, even while the discovery cache is warm.
    const document = await readBoundedJsonFileWithIdentity(candidate.manifestPath, MAX_APP_MANIFEST_BYTES);
    if (!document) continue;
    const parsed = AppManifestSchema.safeParse(document.value);
    if (!parsed.success || (candidate.relativePath !== app && parsed.data.slug !== app)) continue;
    matches.push({
      manifest: parsed.data,
      relativePath: candidate.relativePath,
      appDir: candidate.appDir,
      imported: hasImportedProvenance(document.value),
    });
  }
  return matches.length === 1 ? matches[0]! : null;
}

export function isTrustedFirstParty(resolved: ResolvedApp): boolean {
  const { manifest, imported } = resolved;
  return !imported && manifest.listingTrust === "first_party" && manifest.scope === "personal" && !manifest.hidden;
}

export interface AppOsApp {
  /** One name per installed app, whichever alias was used to find it. */
  identity: string;
  /** The manifest's display name. */
  name: string;
  /** The App OS scopes the manifest lists. Other permissions are ignored. */
  declared: AppOsScope[];
  /** Changes when the app directory is replaced, so a later app never inherits a grant. */
  binding: string;
}

async function directoryBinding(appDir: string): Promise<string | null> {
  const info = await lstat(appDir, { bigint: true });
  if (!info.isDirectory()) return null;
  // Without a creation time, an inode number alone could be reused. Asking
  // again after a change is acceptable; inheriting a grant is not.
  return `${info.ino}:${info.birthtimeNs > BigInt(0) ? info.birthtimeNs : info.ctimeNs}`;
}

/** An installed app as the App OS API sees it, whether or not it may use the API. */
export async function describeInstalledApp(homePath: string, app: string): Promise<{ app: AppOsApp; eligible: boolean } | null> {
  const resolved = await resolveInstalledApp(homePath, app);
  if (!resolved) return null;
  const binding = await directoryBinding(resolved.appDir);
  if (!binding) return null;
  const { manifest, relativePath } = resolved;
  return {
    app: {
      identity: AppIdentitySchema.safeParse(relativePath).success ? relativePath : manifest.slug,
      name: manifest.name.slice(0, MAX_APP_NAME_CHARS),
      declared: [...new Set(manifest.permissions.flatMap(permission => {
        const scope = AppOsScopeSchema.safeParse(permission);
        return scope.success ? [scope.data] : [];
      }))],
      binding,
    },
    eligible: isTrustedFirstParty(resolved),
  };
}

/** The app, only while it is visible, owner-built and personal. Read from disk on every call. */
export async function resolveEligibleApp(homePath: string, app: string): Promise<AppOsApp | null> {
  const described = await describeInstalledApp(homePath, app);
  return described?.eligible ? described.app : null;
}
