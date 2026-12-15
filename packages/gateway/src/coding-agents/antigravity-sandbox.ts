import { constants } from "node:fs";
import { access, lstat, mkdir, readlink, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/**
 * Confined launch for `agy acp`. agy's own modes do not confine it (plan mode
 * is a prompt hint, `--sandbox` blocks nothing, and file edits never ask for
 * permission), so read-only Chat runs agy inside bubblewrap:
 *
 * - an empty root with read-only system directories, the agy executable, and
 *   the workspace bound read-only;
 * - agy's own state (`~/.gemini/antigravity-cli`) as the only writable host
 *   path, with its settings, binaries, and updater re-bound read-only so a turn
 *   cannot change what an unconfined Terminal agy later runs;
 * - a private, size-capped /tmp, fresh /dev and /proc, every namespace except
 *   the network unshared, a cleared environment, and `--die-with-parent`.
 *
 * Nothing else from the owner's home, `/opt/matrix` (gateway secrets), or
 * `/run/user` (the systemd/D-Bus session) is visible inside.
 */
export const MATRIX_BUBBLEWRAP = "/usr/local/libexec/matrix-sandbox/bwrap";
export const SYSTEM_BUBBLEWRAP = "/usr/bin/bwrap";
const SYSTEM_ENTRIES = ["/bin", "/sbin", "/lib", "/lib64", "/lib32", "/libx32"];
const MASKED_DIRECTORIES = ["/etc/matrix"];
const STATE_READ_ONLY = ["settings.json", "bin", "updater", "builtin"];
const TMP_BYTES = 256 * 1024 * 1024;
const MAX_PATH_CHARS = 4_096;

export interface AntigravitySandboxFs {
  lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; uid: number; mode: number }>;
  realpath(path: string): Promise<string>;
  readlink(path: string): Promise<string>;
  access(path: string, mode: number): Promise<void>;
}
const nodeFs: AntigravitySandboxFs = { lstat, realpath, readlink, access };

export interface AntigravitySandboxLayout {
  home: string;
  workspace: string;
  executable: string;
  /** Top-level system entries: merged-/usr symlinks are recreated, real directories bound read-only. */
  system: Array<{ path: string; symlink?: string }>;
  /** Host directories hidden behind an empty tmpfs. */
  masked: string[];
}
export type AntigravitySandboxPreparation =
  | { ok: true; workspace: string; args: string[] }
  | { ok: false; reason: "workspace" | "home" | "state" | "executable" | "system" };

export function antigravityStateDirectory(home: string): string {
  return join(home, ".gemini", "antigravity-cli");
}

/** Pure argv builder; every path must already be validated, absolute, and real. */
export function antigravitySandboxArgs(layout: AntigravitySandboxLayout): string[] {
  const state = antigravityStateDirectory(layout.home);
  const config = join(layout.home, ".config", "antigravity");
  return [
    "--unshare-all", "--unshare-user", "--share-net", "--disable-userns", "--new-session", "--die-with-parent",
    "--clearenv",
    "--setenv", "HOME", layout.home,
    "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
    "--setenv", "LANG", "C.UTF-8",
    "--setenv", "NO_COLOR", "1",
    "--setenv", "TERM", "dumb",
    "--setenv", "TMPDIR", "/tmp",
    "--ro-bind", "/usr", "/usr",
    ...layout.system.flatMap(entry => entry.symlink !== undefined
      ? ["--symlink", entry.symlink, entry.path] : ["--ro-bind", entry.path, entry.path]),
    "--ro-bind", "/etc", "/etc",
    ...layout.masked.flatMap(path => ["--tmpfs", path]),
    "--ro-bind-try", "/run/systemd/resolve", "/run/systemd/resolve",
    "--dev", "/dev",
    "--proc", "/proc",
    "--size", String(TMP_BYTES), "--tmpfs", "/tmp",
    "--ro-bind", layout.executable, layout.executable,
    "--ro-bind", layout.workspace, layout.workspace,
    "--bind", state, state,
    // Every protected name exists (prepare reserves it), so none can be created through the writable parent.
    ...STATE_READ_ONLY.flatMap(name => ["--ro-bind", join(state, name), join(state, name)]),
    "--ro-bind-try", config, config,
    "--chdir", layout.workspace,
    "--", layout.executable, "acp",
  ];
}

function safePath(path: string): boolean {
  return isAbsolute(path) && path.length <= MAX_PATH_CHARS && !/[\0\r\n]/.test(path);
}
function within(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}
function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(String(error.code));
}

/** Root-owned and not group/world-writable, including every parent directory. */
async function protectedExecutable(path: string, fs: AntigravitySandboxFs): Promise<boolean> {
  const file = await fs.lstat(path);
  if (!file.isFile() || file.uid !== 0 || (file.mode & 0o022) !== 0) return false;
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const directory = await fs.lstat(parent);
    if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o022) !== 0) return false;
    if (parent === "/") return true;
  }
}

/** The Matrix copy wins (Ubuntu 26.04 hosts); a missing or tamperable bubblewrap returns undefined. */
export async function resolveAntigravityBubblewrap(fs: AntigravitySandboxFs = nodeFs): Promise<string | undefined> {
  for (const candidate of [MATRIX_BUBBLEWRAP, SYSTEM_BUBBLEWRAP]) {
    try {
      const path = await fs.realpath(candidate);
      if (!safePath(path)) return undefined;
      await fs.access(path, constants.X_OK);
      return await protectedExecutable(path, fs) ? path : undefined;
    } catch (error: unknown) {
      if (!missing(error)) {
        console.warn("[antigravity] Bubblewrap check failed", error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    }
  }
  return undefined;
}

async function systemEntries(fs: AntigravitySandboxFs): Promise<Pick<AntigravitySandboxLayout, "system" | "masked">> {
  const system: AntigravitySandboxLayout["system"] = [];
  for (const path of SYSTEM_ENTRIES) {
    try {
      const entry = await fs.lstat(path);
      if (entry.isSymbolicLink()) {
        const target = await fs.readlink(path);
        if (target.length > 0 && target.length <= 256 && !/[\0\r\n]/.test(target)) system.push({ path, symlink: target });
      } else if (entry.isDirectory()) system.push({ path });
    } catch (error: unknown) {
      if (!missing(error)) throw error;
    }
  }
  const masked: string[] = [];
  for (const path of MASKED_DIRECTORIES) {
    try {
      if ((await fs.lstat(path)).isDirectory()) masked.push(path);
    } catch (error: unknown) {
      if (!missing(error)) throw error;
    }
  }
  return { system, masked };
}

/**
 * Each read-only state path must exist before launch: an absent one would let a
 * turn create it through the writable state directory. Missing names are created
 * owner-only (`settings.json` as `{}`, which means agy's defaults); a symlink or
 * wrong type refuses the run.
 */
async function reserveProtectedState(state: string, fs: AntigravitySandboxFs): Promise<boolean> {
  for (const name of STATE_READ_ONLY) {
    const path = join(state, name);
    const directory = name !== "settings.json";
    try {
      const entry = await fs.lstat(path);
      if (entry.isSymbolicLink() || (directory ? !entry.isDirectory() : !entry.isFile())) return false;
      continue;
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    try {
      if (directory) await mkdir(path, { mode: 0o700 });
      else await writeFile(path, "{}\n", { flag: "wx", mode: 0o600 });
    } catch (error: unknown) {
      // A concurrent turn may have reserved it first; re-check the type next time round.
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const entry = await fs.lstat(path);
      if (entry.isSymbolicLink() || (directory ? !entry.isDirectory() : !entry.isFile())) return false;
    }
  }
  return true;
}

/**
 * Validates the run's paths against the real filesystem and returns the exact
 * bubblewrap argv. The workspace must resolve inside the owner home and outside
 * agy's own state and configuration.
 */
export async function prepareAntigravitySandbox(
  input: { homePath: string; workspace: string; executable: string },
  fs: AntigravitySandboxFs = nodeFs,
): Promise<AntigravitySandboxPreparation> {
  const real = async (path: string) => {
    if (!safePath(path)) return undefined;
    try {
      const resolved = await fs.realpath(path);
      return safePath(resolved) ? resolved : undefined;
    } catch (error: unknown) {
      if (missing(error)) return undefined;
      throw error;
    }
  };
  const home = await real(input.homePath);
  const workspace = await real(input.workspace);
  if (!home || home === "/" || !workspace || !within(home, workspace)) return { ok: false, reason: "workspace" };
  if (within(join(home, ".gemini"), workspace) || within(join(home, ".config", "antigravity"), workspace)) {
    return { ok: false, reason: "workspace" };
  }
  // A read-only mount is still readable: the home itself or a hidden folder in it
  // (credentials, caches, the local terminal token) is never a workspace.
  const top = relative(home, workspace).split(sep)[0] ?? "";
  if (top === "" || top.startsWith(".")) return { ok: false, reason: "home" };
  try {
    if (!(await fs.lstat(workspace)).isDirectory()) return { ok: false, reason: "workspace" };
    const state = await fs.lstat(antigravityStateDirectory(home));
    if (!state.isDirectory() || state.isSymbolicLink()) return { ok: false, reason: "state" };
    if (!(await reserveProtectedState(antigravityStateDirectory(home), fs))) return { ok: false, reason: "state" };
  } catch (error: unknown) {
    if (missing(error)) return { ok: false, reason: "state" };
    throw error;
  }
  const executable = await real(input.executable);
  if (!executable || !(await fs.lstat(executable)).isFile()) return { ok: false, reason: "executable" };
  const entries = await systemEntries(fs);
  // Without /bin (a directory or the merged-/usr link) nothing inside can start.
  if (!entries.system.some(entry => entry.path === "/bin")) return { ok: false, reason: "system" };
  return { ok: true, workspace, args: antigravitySandboxArgs({ home, workspace, executable, ...entries }) };
}
