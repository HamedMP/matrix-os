import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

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

/** Lower case, like the next list: both are also compared ignoring case. */
export const DENIED_FILE_API_PREFIXES: readonly string[] = ["data/browser-profiles", "data/app-gallery-staging",
  // The gallery's record of the starters it installed decides their bridge access.
  "data/app-gallery-installs",
  // Notification config has an owner/revision boundary; generic files must not bypass it.
  "system/notifications.json", "system/coding-agents/notification-preferences"];

/**
 * D9 (spec 2800 §11): extra denied subtrees for a Files root (This computer's home minus secrets, MATRIX_HOME and
 * matrix-node's state), registered by `registerFilesRootPolicy`. Stored root-relative, "/"-joined and lower case
 * (also compared ignoring case: macOS and Windows homes are case-insensitive). Bounded: a gateway has one root.
 */
const MAX_EXCLUSION_ROOTS = 8;
const NO_EXCLUSIONS: readonly string[] = [];
const exclusionsByRoot = new Map<string, readonly string[]>();

function rootRelative(root: string, target: string): string | null {
  const rel = relative(root, target).split(sep).join("/");
  return rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel) ? null : rel.toLowerCase();
}

/** Registers a root's excluded absolute paths (each by its given and its resolved spelling); returns an undo. */
export function setFilesRootExclusions(root: string, excluded: readonly string[]): () => void {
  const roots = [resolve(root)];
  if (existsSync(root)) roots.push(realpathSync(root));
  const rels = new Set<string>();
  for (const path of excluded) {
    const spellings = [resolve(path)];
    if (existsSync(path)) spellings.push(realpathSync(path));
    for (const base of roots) for (const spelling of spellings) {
      const rel = rootRelative(base, spelling);
      if (rel) rels.add(rel);
    }
  }
  const list = [...rels];
  for (const base of roots) {
    exclusionsByRoot.delete(base);
    if (exclusionsByRoot.size >= MAX_EXCLUSION_ROOTS) exclusionsByRoot.delete(exclusionsByRoot.keys().next().value!);
    exclusionsByRoot.set(base, list);
  }
  return () => { for (const base of roots) if (exclusionsByRoot.get(base) === list) exclusionsByRoot.delete(base); };
}

function exclusionsFor(homePath: string): readonly string[] {
  return exclusionsByRoot.get(resolve(homePath)) ?? NO_EXCLUSIONS;
}

const isExcludedRel = (excluded: readonly string[], rel: string) => {
  const lower = rel.toLowerCase();
  return excluded.some(path => lower === path || lower.startsWith(`${path}/`));
};

/** This Files root's excluded subtrees, root-relative and lower case (D9), e.g. for a search tool's skip list. */
export function filesRootExclusionPaths(homePath: string): readonly string[] {
  return exclusionsFor(homePath);
}

/** Whether this Files root leaves anything out (D9); cheap, so callers can skip body inspection otherwise. */
export function hasFilesRootExclusions(homePath: string): boolean {
  return exclusionsFor(homePath).length > 0;
}

/** Whether this Files path is one the owner's Files root leaves out (D9), as opposed to missing or private. */
export function isExcludedFilesPath(homePath: string, requestedPath: string): boolean {
  const excluded = exclusionsFor(homePath);
  if (excluded.length === 0) return false;
  const resolved = resolveWithinHome(homePath, requestedPath);
  return resolved !== null && fileApiRelativePaths(homePath, resolved).some(rel => isExcludedRel(excluded, rel));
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
export const PROTECTED_HOME_PREFIXES: readonly string[] = ["system", "agents"];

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
  return DENIED_FILE_API_PREFIXES.some(prefix => rel === prefix || rel.startsWith(`${prefix}/`)) || isExcludedRel(exclusionsFor(homePath), rel);
}

export function isDeniedFileApiPath(homePath: string, requestedPath: string): boolean {
  const resolved = resolveWithinHome(homePath, requestedPath);
  if (!resolved) return true;
  const excluded = exclusionsFor(homePath);
  return fileApiRelativePaths(homePath, resolved).some(rel => rel === ".." || rel.startsWith("../") || isAbsolute(rel)
    || DENIED_FILE_API_PREFIXES.some(prefix => rel === prefix || rel.startsWith(`${prefix}/`)) || isExcludedRel(excluded, rel));
}

// True when the resolved path is an ancestor of (or equal to) a denied
// subtree: granting it as a workspace root would expose the denied content.
export function containsDeniedFileApiPath(homePath: string, resolvedPath: string): boolean {
  const excluded = exclusionsFor(homePath);
  return fileApiRelativePaths(homePath, resolvedPath).some(rel => rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)
    || DENIED_FILE_API_PREFIXES.some(prefix => prefix === rel || prefix.startsWith(`${rel}/`))
    // Moving or deleting an ancestor would carry an excluded subtree with it.
    || excluded.some(path => path === rel.toLowerCase() || path.startsWith(`${rel.toLowerCase()}/`)));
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
