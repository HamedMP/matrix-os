import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isLegacyDiscoveryHostKeyPath, LEGACY_DISCOVERY_HOST_KEY_PATH } from "./discovery/host-key-paths.js";

export function resolveWithinHome(
  homePath: string,
  requestedPath: string,
): string | null {
  const base = resolve(homePath);
  const target = resolve(base, requestedPath);
  const rel = relative(base, target);

  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    return target;
  }

  return null;
}

const DENIED_FILE_API_PREFIXES = ["data/browser-profiles", "data/app-gallery-staging",
  // Notification config has an owner/revision boundary; generic files must not bypass it.
  "system/notifications.json", "system/coding-agents/notification-preferences",
  // The keys that protect Discover respondent emails stay on this host.
  "data/discovery/secrets", LEGACY_DISCOVERY_HOST_KEY_PATH];

function isDeniedRelativePath(path: string): boolean {
  return isLegacyDiscoveryHostKeyPath(path)
    || DENIED_FILE_API_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

function fileApiRelativePaths(homePath: string, resolvedPath: string): string[] {
  const paths = [relative(resolve(homePath), resolvedPath).split(sep).join("/")];
  if (!existsSync(homePath)) return paths;

  // Missing descendants still inherit the canonical location of an existing parent.
  let ancestor = resolvedPath;
  const missingSegments: string[] = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) return paths;
    missingSegments.push(basename(ancestor));
    ancestor = parent;
  }
  const canonicalPath = resolve(realpathSync(ancestor), missingSegments.reverse().join(sep));
  paths.push(relative(realpathSync(homePath), canonicalPath).split(sep).join("/"));
  return paths;
}

// OS-owned subtrees that must never receive user-created folders. Mirrors
// project-manager.ts's folder-project guard: the home root itself, every
// top-level dot directory (.trash, .hermes, .claude, .ssh, ...), and the
// listed prefixes are owner/tool state, never user workspace content.
const PROTECTED_HOME_PREFIXES = ["system", "agents"];

export function isProtectedHomeSubpath(homePath: string, resolvedPath: string): boolean {
  const rel = relative(resolve(homePath), resolvedPath);
  if (rel === "") return true;
  const firstSegment = rel.split(sep)[0];
  if (firstSegment === undefined) return false;
  if (firstSegment.startsWith(".")) return true;
  return PROTECTED_HOME_PREFIXES.includes(firstSegment);
}

/**
 * The denied-subtree check on the requested name alone, with no disk access.
 * Only for callers that refuse every symlink component asynchronously
 * themselves, so no alias can reach a denied subtree under another name.
 */
export function isLexicallyDeniedFileApiPath(homePath: string, requestedPath: string): boolean {
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved) return true;
  const rel = relative(resolve(homePath), resolved).split(sep).join("/");
  return isDeniedRelativePath(rel);
}

export function isDeniedFileApiPath(homePath: string, requestedPath: string): boolean {
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved) return true;
  return fileApiRelativePaths(homePath, resolved).some(rel => rel === ".." || rel.startsWith("../") || isAbsolute(rel)
    || isDeniedRelativePath(rel));
}

// True when the resolved path is an ancestor of (or equal to) a denied
// subtree: granting it as a workspace root would expose the denied content.
export function containsDeniedFileApiPath(homePath: string, resolvedPath: string): boolean {
  return fileApiRelativePaths(homePath, resolvedPath).some(rel => rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)
    || isLegacyDiscoveryHostKeyPath(rel)
    || DENIED_FILE_API_PREFIXES.some(prefix => prefix === rel || prefix.startsWith(`${rel}/`)));
}

/** Recursive mutations must not relocate or expose a private subtree through its ancestor. */
export function isDeniedFileApiMutationPath(homePath: string, requestedPath: string): boolean {
  const resolved = resolveWithinHome(homePath, requestedPath);
  return !resolved || isDeniedFileApiPath(homePath, requestedPath) || containsDeniedFileApiPath(homePath, resolved);
}

function isWithinRealPath(baseReal: string, candidateReal: string): boolean {
  return candidateReal === baseReal || candidateReal.startsWith(`${baseReal}${sep}`);
}

export function resolveExistingFileApiPath(
  homePath: string,
  requestedPath: string,
): string | null {
  if (isDeniedFileApiPath(homePath, requestedPath)) return null;
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved || !existsSync(resolved)) return null;
  const entry = lstatSync(resolved);
  if (entry.isSymbolicLink()) return null;
  const baseReal = realpathSync(resolve(homePath));
  const targetReal = realpathSync(resolved);
  return isWithinRealPath(baseReal, targetReal) ? resolved : null;
}

export function resolveWritableFileApiPath(
  homePath: string,
  requestedPath: string,
): string | null {
  if (isDeniedFileApiPath(homePath, requestedPath)) return null;
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved) return null;

  const base = resolve(homePath);
  const baseReal = realpathSync(base);
  const rel = relative(base, resolved);
  const segments = rel.split(sep).filter(Boolean);
  let current = base;
  for (const segment of segments.slice(0, -1)) {
    current = resolve(current, segment);
    if (!existsSync(current)) break;
    const stats = lstatSync(current);
    if (stats.isSymbolicLink()) return null;
    if (!stats.isDirectory()) return null;
    if (!isWithinRealPath(baseReal, realpathSync(current))) return null;
  }

  const parent = dirname(resolved);
  if (existsSync(parent)) {
    const parentStats = lstatSync(parent);
    if (parentStats.isSymbolicLink() || !parentStats.isDirectory()) return null;
    if (!isWithinRealPath(baseReal, realpathSync(parent))) return null;
  }
  if (existsSync(resolved) && lstatSync(resolved).isSymbolicLink()) return null;
  return resolved;
}
