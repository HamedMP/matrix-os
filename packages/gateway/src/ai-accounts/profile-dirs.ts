import { lstat, mkdir, readdir, rm, chmod } from "node:fs/promises";
import { z } from "zod/v4";
import { resolveWithinHome } from "../path-security.js";

/**
 * Per-account harness profiles (spec 2792 E3, LC-18). Each pool member gets
 * its own config directory under `~/.matrix/ai-accounts/<member-id>`, mode
 * 0700, so two logins of the same harness coexist on one computer. Paths come
 * from the member id only (a UUID) and go through `resolveWithinHome`; a
 * symlink anywhere on the path is refused. Credential material never leaves
 * the directory: this module returns paths, not contents.
 */
export const ACCOUNT_PROFILE_ROOT = ".matrix/ai-accounts";
const MemberId = z.uuid();

/** The env var each harness reads for its config root. */
const HARNESS_CONFIG_ENV = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
} as const;
export type ProfileHarness = keyof typeof HARNESS_CONFIG_ENV;

export class ProfilePathRefused extends Error {
  constructor() { super("profile_path_refused"); this.name = "ProfilePathRefused"; }
}

async function refuseSymlinks(homePath: string, target: string): Promise<void> {
  const segments = target.slice(homePath.length).split("/").filter(Boolean);
  let current = homePath;
  for (const segment of segments) {
    current = `${current}/${segment}`;
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new ProfilePathRefused();
    } catch (error: unknown) {
      if (error instanceof ProfilePathRefused) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

function profilePath(homePath: string, memberId: string): string {
  if (!MemberId.safeParse(memberId).success) throw new ProfilePathRefused();
  const target = resolveWithinHome(homePath, `${ACCOUNT_PROFILE_ROOT}/${memberId}`);
  if (!target) throw new ProfilePathRefused();
  return target;
}

/**
 * The env a spawner (WS-4/WS-5) adds when it runs a harness on a pool member:
 * `{ CLAUDE_CONFIG_DIR }` or `{ CODEX_HOME }`. Creates the directory (0700)
 * on first use. Harnesses without per-profile config get `{}`.
 */
export async function resolveHarnessAccountEnv(homePath: string, harness: string, memberId: string): Promise<Record<string, string>> {
  if (!Object.hasOwn(HARNESS_CONFIG_ENV, harness)) return {};
  const target = profilePath(homePath, memberId);
  await refuseSymlinks(homePath, target);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await chmod(target, 0o700);
  await refuseSymlinks(homePath, target);
  return { [HARNESS_CONFIG_ENV[harness as ProfileHarness]]: target };
}

/** Deletes a member's profile with the member (symlinks are never followed). */
export async function removeHarnessProfile(homePath: string, memberId: string): Promise<void> {
  const target = profilePath(homePath, memberId);
  await refuseSymlinks(homePath, target);
  await rm(target, { recursive: true, force: true });
}

/** Profiles on disk whose member no longer exists (for a cleanup sweep). Bounded to 64 entries. */
export async function orphanedProfiles(homePath: string, liveMemberIds: ReadonlySet<string>): Promise<string[]> {
  const root = resolveWithinHome(homePath, ACCOUNT_PROFILE_ROOT);
  if (!root) return [];
  try {
    if ((await lstat(root)).isSymbolicLink()) return [];
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && MemberId.safeParse(entry.name).success && !liveMemberIds.has(entry.name))
      .map((entry) => entry.name)
      .slice(0, 64);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
