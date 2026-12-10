import { lstat, mkdir, readdir, rm, chmod, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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

const resolvedClaudeProfile = Symbol("resolvedClaudeProfile");
export type ExistingClaudePoolProfile = Readonly<{
  [resolvedClaudeProfile]: true;
  directory: string;
  runtimeHome: string;
  memberId: string;
  assertCurrent(): Promise<void>;
}>;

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

async function assertUnsharedClaudeFiles(directory: string, uid: bigint): Promise<void> {
  for (const name of [".credentials.json", ".claude.json", ".claude.json.backup"]) {
    try {
      const state = await lstat(join(directory, name), { bigint: true });
      if (!state.isFile() || state.uid !== uid || state.nlink !== 1n || (state.mode & 0o022n) !== 0n) {
        throw new ProfilePathRefused();
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** Inspect the profile of an already authorized member without creating or changing files. */
export async function inspectClaudePoolProfile(homePath: string, memberId: string): Promise<ExistingClaudePoolProfile | null> {
  const runtimeHome = resolve(homePath);
  const uid = process.getuid?.();
  if (uid === undefined) throw new ProfilePathRefused();
  // Validate the member even when its runtime directory has not been provisioned.
  profilePath(runtimeHome, memberId);
  try {
    const home = await realpath(runtimeHome);
    const directory = profilePath(home, memberId);
    const poolRoot = dirname(directory);
    const ancestors = [home, dirname(poolRoot), poolRoot, directory];
    const ownerUid = BigInt(uid);
    const readIdentity = async () => {
      if (await realpath(runtimeHome) !== home) throw new ProfilePathRefused();
      const identity = [];
      for (const ancestor of ancestors) {
        const info = await lstat(ancestor, { bigint: true });
        const writableByOthers = (info.mode & 0o022n) !== 0n;
        const privateProfile = ancestor !== directory || (info.mode & 0o777n) === 0o700n;
        if (!info.isDirectory() || info.uid !== ownerUid || writableByOthers || !privateProfile) throw new ProfilePathRefused();
        identity.push(`${info.dev}:${info.ino}`);
      }
      await assertUnsharedClaudeFiles(directory, ownerUid);
      return identity.join("/");
    };
    const identity = await readIdentity();
    return Object.freeze({
      [resolvedClaudeProfile]: true as const, runtimeHome, directory, memberId,
      async assertCurrent() {
        if (await readIdentity() !== identity) throw new ProfilePathRefused();
      },
    });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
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
