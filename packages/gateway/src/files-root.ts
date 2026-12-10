import { existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { setFilesRootExclusions } from "./path-security.js";

/**
 * D9 (spec 2800 §11; Hamed 15:1x): where Files reads on this gateway.
 * - `root`: the Files root. On This computer the local-profile launcher sets MATRIX_FILES_ROOT to the OS account's home
 *   (from the account database, not $HOME); unset, it is MATRIX_HOME, so cloud runtimes are unchanged.
 * - `stateHome`: where Files keeps its own state (Trash, tags, recents, versions); always MATRIX_HOME, never `~`.
 * - `excluded`: computed here, not passed in, so a launcher bug can't drop one: Hamed's ~/.ssh, keychains, MATRIX_HOME
 *   and matrix-node's state, plus matrix-node's recommended secrets folders (t1jb: safe side). MATRIX_FILES_EXCLUDE may
 *   only add (the launcher passes matrix-node's folders when XDG_* or MATRIX_NODE_* moved them).
 */
export interface FilesRootPolicy {
  root: string;
  stateHome: string;
  excluded: readonly string[];
  /** The root isn't MATRIX_HOME: Files' state features stay off until they keep their state in MATRIX_HOME. */
  separate: boolean;
}

const MAX_EXTRA_EXCLUSIONS = 64;
const MAX_PATH_LENGTH = 4096;

/** Home-relative folders Files never shows on This computer (the full list is in spec 2800 §11 D9). */
export function defaultFilesExclusions(platform: NodeJS.Platform): readonly string[] {
  const common = [
    ".ssh", ".gnupg", ".password-store", ".netrc", ".aws", ".config/gcloud", ".kube", ".docker/config.json",
    // matrix-node's config, state and data at their default places (the pairing key lives here).
    ".config/matrix-node", ".local/state/matrix-node", ".local/share/matrix-node",
  ];
  if (platform === "darwin") return [...common, "Library"]; // keychains and browser profiles; all of it for v1
  if (platform === "win32") {
    return [...common, "AppData/Roaming/Microsoft/Credentials", "AppData/Roaming/Microsoft/Protect", "AppData/Local/Microsoft/Credentials",
      "AppData/Local/Google/Chrome/User Data", "AppData/Local/Microsoft/Edge/User Data", "AppData/Roaming/Mozilla/Firefox/Profiles"];
  }
  return [...common, ".local/share/keyrings", ".mozilla", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/microsoft-edge"];
}

function usableDirectory(path: string | undefined): string | null {
  if (!path || path.length > MAX_PATH_LENGTH || /[\u0000-\u001f]/.test(path) || !isAbsolute(path)) return null;
  try {
    return existsSync(path) && statSync(path).isDirectory() ? realpathSync(path) : null;
  } catch (error: unknown) {
    console.error("[files-root] MATRIX_FILES_ROOT unreadable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

function extraExclusions(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(delimiter)
    .filter((path) => path.length > 0 && path.length <= MAX_PATH_LENGTH && isAbsolute(path) && !/[\u0000-\u001f]/.test(path))
    .slice(0, MAX_EXTRA_EXCLUSIONS)
    .map((path) => resolve(path));
}

export function createFilesRootPolicy(options: { matrixHome: string; env: Readonly<Record<string, string | undefined>>; platform: NodeJS.Platform }): FilesRootPolicy {
  const { matrixHome, env, platform } = options;
  const configured = env.MATRIX_FILES_ROOT?.trim();
  // Windows aliases (trailing dots/spaces, 8.3 short names, ':' streams) defeat the exclusion compare and Node's
  // realpath doesn't canonicalise them; until it is done properly, Windows keeps Files in MATRIX_HOME (review P1).
  if (configured && platform === "win32") {
    console.error("[files-root] MATRIX_FILES_ROOT isn't supported on Windows yet; Files stays in the Matrix home");
    return { root: matrixHome, stateHome: matrixHome, excluded: [], separate: false };
  }
  const root = configured ? usableDirectory(configured) : null;
  if (configured && !root) console.error("[files-root] MATRIX_FILES_ROOT is not an absolute, existing folder; Files stays in the Matrix home");
  if (!root || resolve(root) === resolve(matrixHome)) return { root: matrixHome, stateHome: matrixHome, excluded: [], separate: false };
  const excluded = [...new Set([
    ...defaultFilesExclusions(platform).map((path) => join(root, path)),
    resolve(matrixHome),
    ...extraExclusions(env.MATRIX_FILES_EXCLUDE),
  ])];
  return { root, stateHome: matrixHome, excluded, separate: true };
}

/** Applies a policy's exclusions to every Files path check for its root; returns an undo. */
export function registerFilesRootPolicy(policy: FilesRootPolicy): () => void {
  if (policy.excluded.length === 0) return () => undefined;
  return setFilesRootExclusions(policy.root, policy.excluded);
}

const gatewayPolicies = new Map<string, FilesRootPolicy>();

/** The gateway's Files root for this MATRIX_HOME, from its environment; its exclusions are applied once. */
export function gatewayFilesRoot(matrixHome: string, env: Readonly<Record<string, string | undefined>> = process.env): FilesRootPolicy {
  const known = gatewayPolicies.get(matrixHome);
  if (known) return known;
  const policy = createFilesRootPolicy({ matrixHome, env, platform: process.platform });
  registerFilesRootPolicy(policy);
  if (gatewayPolicies.size >= 8) gatewayPolicies.delete(gatewayPolicies.keys().next().value!);
  gatewayPolicies.set(matrixHome, policy);
  if (policy.separate) console.info(`[files-root] Files root is the account home with ${policy.excluded.length} excluded paths`);
  return policy;
}
