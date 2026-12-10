import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/**
 * The one place a Codex runner's control socket path is decided.
 *
 * The gateway resolves it (launch, control client, deletion, sweep) and passes
 * it to the runner in its config; the runner only validates what it receives.
 * A Unix socket path is limited by sun_path (107 usable bytes on Linux, 103 on
 * macOS). The default sits next to the session's provider transcript; a home
 * too long for that uses a short owner-private runtime directory instead.
 */
export const CODEX_CONTROL_SOCKET_MAX_BYTES = process.platform === "darwin" ? 103 : 107;
const SESSION_ID = /^sess_[A-Za-z0-9_-]{1,128}$/;
const RUNTIME_SOCKET_NAME = /^codex-[a-f0-9]{12}-[a-f0-9]{16}\.sock$/;
const SWEEPABLE_SOCKET_NAME = /^(?:sess_[A-Za-z0-9_-]{1,128}|codex-[a-f0-9]{12}-[a-f0-9]{16})\.sock$/;
const RUNTIME_DIRECTORY_NAME = /^matrix-codex(?:-\d{1,10})?$/;
const UNSAFE_PATH_TEXT = /[\u0000\r\n]/;
const MAX_SWEEP_ENTRIES = 256;
const SWEEP_MIN_AGE_MS = 60_000;
const PROBE_TIMEOUT_MS = 1_000;

export class CodexControlPathUnavailable extends Error {
  constructor(options) {
    super("Codex control socket path is unavailable", options);
    this.name = "CodexControlPathUnavailable";
  }
}

function errorCode(error) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function fits(path) {
  return Buffer.byteLength(path, "utf8") <= CODEX_CONTROL_SOCKET_MAX_BYTES;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function parseSessionId(sessionId) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new CodexControlPathUnavailable();
  return sessionId;
}

function currentUid() {
  return process.getuid?.();
}

/** Today's path: beside the session's provider transcript. */
export function codexDefaultControlPath(homePath, sessionId) {
  return join(resolve(homePath), "system", "coding-agents", "provider-events", `${parseSessionId(sessionId)}.sock`);
}

/** Stable per (home, session), so two homes on one machine never share a name. */
export function codexRuntimeControlSocketName(homePath, sessionId) {
  return `codex-${sha256(resolve(homePath)).slice(0, 12)}-${sha256(parseSessionId(sessionId)).slice(0, 16)}.sock`;
}

const MISSING_OR_DENIED = new Set(["ENOENT", "ENOTDIR", "EACCES", "ELOOP"]);

async function isPrivateDirectory(path, uid) {
  let info;
  try { info = await lstat(path); } catch (error) {
    if (MISSING_OR_DENIED.has(errorCode(error))) return false;
    throw error;
  }
  return info.isDirectory() && !info.isSymbolicLink() && info.uid === uid && (info.mode & 0o777) === 0o700;
}

/** Never adopts a pre-created directory that is a symlink, foreign-owned or not exactly 0700. */
async function privateDirectory(path, uid, create) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); } catch (error) {
      if (errorCode(error) !== "EEXIST") throw new CodexControlPathUnavailable({ cause: error });
    }
  }
  if (!await isPrivateDirectory(path, uid)) throw new CodexControlPathUnavailable();
  return path;
}

function usableAbsolute(value) {
  return typeof value === "string" && value.length > 0 && isAbsolute(value) && !UNSAFE_PATH_TEXT.test(value);
}

/**
 * The short runtime directory: `$XDG_RUNTIME_DIR/matrix-codex` when that base
 * is an owner-private 0700 directory, else `<tmp>/matrix-codex-<uid>`.
 */
export async function codexControlRuntimeDirectory(options = {}) {
  const env = options.env ?? process.env;
  const uid = options.uid ?? currentUid();
  const create = options.create === true;
  if (!Number.isSafeInteger(uid) || uid < 0) throw new CodexControlPathUnavailable();
  const xdg = env.XDG_RUNTIME_DIR;
  if (usableAbsolute(xdg) && await isPrivateDirectory(resolve(xdg), uid)) {
    return privateDirectory(join(resolve(xdg), "matrix-codex"), uid, create);
  }
  const tmpRoot = options.tmpRoot ?? tmpdir();
  if (!usableAbsolute(tmpRoot)) throw new CodexControlPathUnavailable();
  return privateDirectory(join(resolve(tmpRoot), `matrix-codex-${uid}`), uid, create);
}

/**
 * Resolve the control socket for (home, session). `create` makes the runtime
 * directory when needed (launch only); readers verify it without creating it.
 * Throws CodexControlPathUnavailable when no safe path fits.
 */
export async function resolveCodexControlPath(options) {
  const defaultPath = codexDefaultControlPath(options.homePath, options.sessionId);
  if (fits(defaultPath)) return defaultPath;
  const directory = await codexControlRuntimeDirectory(options);
  const path = join(directory, codexRuntimeControlSocketName(options.homePath, options.sessionId));
  if (!fits(path)) throw new CodexControlPathUnavailable();
  return path;
}

/**
 * Runner-side check of the path the gateway passed. Accepts only the
 * transcript sibling or this session's exact name in an owner-private 0700
 * runtime directory, and only when it fits sun_path.
 */
export async function assertCodexRunnerControlPath(controlPath, eventPath, options = {}) {
  if (
    !usableAbsolute(controlPath) || resolve(controlPath) !== controlPath || !controlPath.endsWith(".sock")
    || !fits(controlPath) || !usableAbsolute(eventPath) || !eventPath.endsWith(".jsonl")
  ) throw new CodexControlPathUnavailable();
  if (controlPath === `${eventPath.slice(0, -".jsonl".length)}.sock`) return controlPath;
  const sessionId = basename(eventPath, ".jsonl");
  const homePath = resolve(dirname(eventPath), "../../..");
  const name = basename(controlPath);
  const directory = dirname(controlPath);
  if (!RUNTIME_SOCKET_NAME.test(name) || name !== codexRuntimeControlSocketName(homePath, sessionId)
    || !RUNTIME_DIRECTORY_NAME.test(basename(directory))) throw new CodexControlPathUnavailable();
  const uid = options.uid ?? currentUid();
  if (!Number.isSafeInteger(uid)) throw new CodexControlPathUnavailable();
  await privateDirectory(directory, uid, false);
  return controlPath;
}

/** Remove one control socket: only a real socket, never a symlink or file. */
export async function removeCodexControlSocket(path) {
  let info;
  try { info = await lstat(path); } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  if (!info.isSocket() || info.isSymbolicLink()) return false;
  try { await unlink(path); } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  return true;
}

function probeListener(path) {
  return new Promise((resolve) => {
    const socket = createConnection({ path });
    let settled = false;
    const settle = (state) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle("unknown"));
    socket.once("connect", () => settle("live"));
    socket.once("error", (error) => settle(errorCode(error) === "ECONNREFUSED" ? "stale" : "unknown"));
  });
}

/**
 * The recurring sweep for one home: its transcript directory and, when it
 * exists, the shared runtime directory. Watched sessions are never probed.
 */
export async function sweepCodexControlSocketsForHome(options) {
  const directories = [dirname(codexDefaultControlPath(options.homePath, "sess_sweep"))];
  try {
    directories.push(await codexControlRuntimeDirectory({ ...options, create: false }));
  } catch (error) {
    if (!(error instanceof CodexControlPathUnavailable)) throw error;
  }
  const protectedNames = new Set();
  for (const sessionId of options.liveSessionIds) {
    if (!SESSION_ID.test(sessionId)) continue;
    protectedNames.add(`${sessionId}.sock`);
    protectedNames.add(codexRuntimeControlSocketName(options.homePath, sessionId));
  }
  return sweepCodexControlSockets({ directories, protectedNames, now: options.now, uid: options.uid });
}

/**
 * Remove control sockets whose runner died without its own cleanup (SIGKILL).
 * Bounded scan, owner's real sockets only (lstat, never a symlink), older than
 * the bind/listen window, skipping protected (watched) names, and only when
 * nothing listens (ECONNREFUSED). The inode is rechecked before unlink.
 */
export async function sweepCodexControlSockets(options) {
  const now = options.now ?? Date.now();
  const minAgeMs = options.minAgeMs ?? SWEEP_MIN_AGE_MS;
  const protectedNames = options.protectedNames ?? new Set();
  const probe = options.probe ?? probeListener;
  const uid = options.uid ?? currentUid();
  let removed = 0;
  for (const directory of options.directories) {
    let names;
    try { names = await readdir(directory); } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") continue;
      throw error;
    }
    for (const name of names.slice(0, MAX_SWEEP_ENTRIES)) {
      if (!SWEEPABLE_SOCKET_NAME.test(name) || protectedNames.has(name)) continue;
      const path = join(directory, name);
      let info;
      try { info = await lstat(path); } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      if (!info.isSocket() || info.isSymbolicLink() || info.uid !== uid || now - info.mtimeMs < minAgeMs) continue;
      if (await probe(path) !== "stale") continue;
      let current;
      try { current = await lstat(path); } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      if (current.dev !== info.dev || current.ino !== info.ino) continue;
      if (await removeCodexControlSocket(path)) removed += 1;
    }
  }
  return removed;
}
