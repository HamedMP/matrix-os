import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { AppIdentitySchema } from "@matrix-os/contracts";
import { AppOsScopeSchema, appOsDisplayName, type AppOsScope } from "@matrix-os/contracts/app-os";
import { APP_INDEX_SKIP_DIRS, listUniqueAppManifests, MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { AppManifestSchema, type AppManifest } from "../app-runtime/manifest-schema.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";

function hasImportedProvenance(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (Object.hasOwn(value, "installed_from") || Object.hasOwn(value, "forked_from"));
}

export interface ResolvedApp {
  manifest: AppManifest;
  relativePath: string;
  appDir: string;
  imported: boolean;
  /** Names the directory this manifest was read from; null when it changed during the read. */
  binding: string | null;
}

/** Null when nothing, or something other than a directory, is there. */
export async function directoryBinding(appDir: string): Promise<string | null> {
  let info: BigIntStats;
  try { info = await lstat(appDir, { bigint: true }); }
  catch (error: unknown) {
    if (error instanceof Error && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  if (!info.isDirectory()) return null;
  // Without a creation time, an inode number alone could be reused. Asking
  // again after a change is acceptable; inheriting a grant is not.
  return `${info.ino}:${info.birthtimeNs > BigInt(0) ? info.birthtimeNs : info.ctimeNs}`;
}

/**
 * The bindings of every directory under `apps/` that could hold an app, whether
 * or not its manifest is valid. Throws when one cannot be read: an approval is
 * only given up for an app that is known to be gone.
 */
export async function appDirectoryBindings(directory: string, found = new Set<string>()): Promise<Set<string>> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || APP_INDEX_SKIP_DIRS.has(entry.name)) continue;
    const path = join(directory, entry.name);
    const binding = await directoryBinding(path);
    if (binding) found.add(binding);
    await appDirectoryBindings(path, found);
  }
  return found;
}

/** The single installed app the identity names, re-read from its manifest; null when absent or ambiguous. */
export async function resolveInstalledApp(homePath: string, app: string): Promise<ResolvedApp | null> {
  const manifests = await listUniqueAppManifests(join(homePath, "apps"));
  const candidates = manifests.filter(candidate => candidate.relativePath === app || candidate.slug === app);
  const matches: ResolvedApp[] = [];
  for (const candidate of candidates) {
    // The index is bounded and briefly cached for discovery. Authorization
    // always re-reads the exact manifest so a trust downgrade takes effect
    // before a provider action, even while the discovery cache is warm.
    const binding = await directoryBinding(candidate.appDir);
    const document = await readBoundedJsonFileWithIdentity(candidate.manifestPath, MAX_APP_MANIFEST_BYTES);
    if (!document) continue;
    const parsed = AppManifestSchema.safeParse(document.value);
    if (!parsed.success || (candidate.relativePath !== app && parsed.data.slug !== app)) continue;
    matches.push({
      manifest: parsed.data,
      relativePath: candidate.relativePath,
      appDir: candidate.appDir,
      imported: hasImportedProvenance(document.value),
      binding: await directoryBinding(candidate.appDir) === binding ? binding : null,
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
  /** The manifest's name, made safe to show. */
  name: string;
  /** The App OS scopes the manifest lists. Other permissions are ignored. */
  declared: AppOsScope[];
  /** Changes when the app directory is replaced, so a later app never inherits a grant. */
  binding: string;
}

/** The opaque name of this installation that an approval request carries and the approval returns. */
export function appInstallation(app: Pick<AppOsApp, "identity" | "binding">): string {
  return createHash("sha256").update(`${app.identity}\0${app.binding}`).digest("hex");
}

/** Whether a host's `installation` names exactly this resolved app. A missing one never does. */
export function isAppInstallation(app: Pick<AppOsApp, "identity" | "binding">, installation: string | undefined): boolean {
  return timingSafeStringEquals(installation, appInstallation(app));
}

/** An installed app as the App OS API sees it, whether or not it may use the API. */
export async function describeInstalledApp(homePath: string, app: string): Promise<{ app: AppOsApp; eligible: boolean } | null> {
  const resolved = await resolveInstalledApp(homePath, app);
  if (!resolved?.binding) return null;
  const { manifest, relativePath, binding } = resolved;
  const identity = AppIdentitySchema.safeParse(relativePath).success ? relativePath : manifest.slug;
  return {
    app: {
      identity,
      name: appOsDisplayName(manifest.name, identity),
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
