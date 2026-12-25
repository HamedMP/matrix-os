// Ensures the owner's herdr-core is up and speaks a protocol this runtime
// accepts (spec 2772 A1). On a Matrix computer the core runs as the user unit
// `matrix-herdr-core.service`; on a self-hosted machine it is the owner's own
// core, which Matrix connects to but never starts, restarts or replaces.
import { lstat, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { HerdrCoreUnavailableReason } from "@matrix-os/contracts/terminal-engine";
import {
  connectHc,
  HcProtocolError,
  HcVersionMismatchError,
  type HcConnection,
  type HcSocket,
} from "@matrix-os/herdr-core-client/client";

export const MATRIX_HC_SESSION = "matrix";
export const HERDR_CORE_UNIT = "matrix-herdr-core.service";
const HC_TIMEOUT_MS = 5_000;
const START_WAIT_MS = 10_000;
const START_POLL_MS = 100;
const SESSION_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const NO_CORE_CODES = new Set(["ENOENT", "ECONNREFUSED", "ENOTSOCK"]);

export const DEFAULT_HERDR_CORE_VERSION_FILE = "/opt/matrix/bin/HERDR_CORE_VERSION";
const VERSION_PATTERN = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/;

/**
 * The herdr-core version the host bundle pinned, from `MATRIX_HERDR_CORE_VERSION`
 * or the bundle's version file. Null when this host has no bundled core.
 */
export async function readPinnedHerdrCoreVersion(
  env: Partial<Record<string, string | undefined>>,
  versionFile = DEFAULT_HERDR_CORE_VERSION_FILE,
): Promise<string | null> {
  const fromEnv = env.MATRIX_HERDR_CORE_VERSION?.trim();
  if (fromEnv) return VERSION_PATTERN.test(fromEnv) ? fromEnv : null;
  try {
    const info = await lstat(versionFile);
    if (!info.isFile() || info.size > 64) return null;
    const value = (await readFile(versionFile, "utf8")).trim();
    return VERSION_PATTERN.test(value) ? value : null;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export class HerdrCoreUnavailableError extends Error {
  readonly reason: HerdrCoreUnavailableReason;
  /** `otherVersion`: a healthy core answered, but not the pinned version. */
  constructor(reason: HerdrCoreUnavailableReason, readonly otherVersion = false) {
    super("herdr-core unavailable");
    this.name = "HerdrCoreUnavailableError";
    this.reason = reason;
  }
}

/** herdr-core's own socket layout: `$XDG_RUNTIME_DIR/herdr-core/$HC_SESSION.sock`. */
export function herdrCoreSocketPath(env: Partial<Record<string, string | undefined>>): string {
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  const session = env.HC_SESSION?.trim() || MATRIX_HC_SESSION;
  if (!runtimeDir || !runtimeDir.startsWith("/") || !SESSION_PATTERN.test(session)) {
    throw new HerdrCoreUnavailableError("unavailable");
  }
  return join(runtimeDir, "herdr-core", `${session}.sock`);
}

export type HerdrCoreMode =
  /** Matrix started this core: it must be the pinned version, and Matrix may start its unit. */
  | {
      managed: true; expectedVersion: string; startUnit(): Promise<void>;
      /** Restarts the unit onto the pinned binary after an update; programs live on in their holders. */
      restartUnit?(): Promise<void>;
    }
  /** The owner's core (self-host): any version of protocol generation 1; never started. */
  | { managed: false };

export interface EnsureHerdrCoreOptions {
  socketPath: string;
  mode: HerdrCoreMode;
  /** Injectable for failure tests only; production dials the Unix socket. */
  openSocket?: (path: string) => HcSocket;
  timeoutMs?: number;
  /** How long a just-started unit may take to open its socket. */
  startWaitMs?: number;
}

export interface HerdrCoreHandle {
  socketPath: string;
  version: string;
  managed: boolean;
}

function dialUnix(path: string): HcSocket {
  const socket = createConnection(path);
  socket.setNoDelay(true);
  return socket;
}

function noCoreListening(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && NO_CORE_CODES.has(code);
}

function classify(error: unknown): HerdrCoreUnavailableError {
  if (error instanceof HerdrCoreUnavailableError) return error;
  if (error instanceof HcVersionMismatchError || error instanceof HcProtocolError) {
    return new HerdrCoreUnavailableError("incompatible", error instanceof HcVersionMismatchError);
  }
  if (noCoreListening(error)) return new HerdrCoreUnavailableError("not_running");
  return new HerdrCoreUnavailableError("unavailable");
}

/** One handshake, bounded by `timeoutMs`; a late answer is closed, never leaked. */
export function connectHerdrCore(options: EnsureHerdrCoreOptions): Promise<HcConnection> {
  const timeoutMs = options.timeoutMs ?? HC_TIMEOUT_MS;
  const open = options.openSocket ?? dialUnix;
  const acceptance = options.mode.managed
    ? { expectedVersion: options.mode.expectedVersion }
    : { accepts: () => true };
  return new Promise<HcConnection>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      reject(new HerdrCoreUnavailableError("timeout"));
    }, timeoutMs);
    connectHc({ open: () => open(options.socketPath), timeoutMs: timeoutMs + 1_000, ...acceptance }).then(
      (connection) => {
        if (done) { connection.close(); return; }
        done = true;
        clearTimeout(timer);
        resolve(connection);
      },
      (error: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(classify(error));
      },
    );
  });
}

async function probe(options: EnsureHerdrCoreOptions): Promise<HerdrCoreHandle> {
  const connection = await connectHerdrCore(options);
  const version = connection.version;
  connection.close();
  return { socketPath: options.socketPath, version, managed: options.mode.managed };
}

/** Polls until the core answers; `untilPinned` also waits out an old core that is still shutting down. */
async function waitForCore(options: EnsureHerdrCoreOptions, untilPinned = false): Promise<HerdrCoreHandle> {
  const deadline = Date.now() + (options.startWaitMs ?? START_WAIT_MS);
  for (;;) {
    try {
      return await probe(options);
    } catch (error: unknown) {
      const failure = classify(error);
      if (!(failure.reason === "not_running" || (untilPinned && failure.otherVersion)) || Date.now() >= deadline) throw failure;
    }
    await new Promise((done) => setTimeout(done, START_POLL_MS));
  }
}

async function liveTerminals(options: EnsureHerdrCoreOptions): Promise<string[]> {
  const connection = await connectHerdrCore(options);
  try {
    const listed = await connection.call("terminal.list", { all: false }, options.timeoutMs ?? HC_TIMEOUT_MS) as { terminals?: unknown };
    return Array.isArray(listed?.terminals) ? listed.terminals.slice(0, 4_096).map((terminal) => String((terminal as { address?: unknown })?.address)) : [];
  } finally {
    connection.close();
  }
}

/** One version reconcile per managed core and runtime process, shared by every caller; a failed one is not retried. */
const reconciles = new WeakMap<object, Promise<void>>();

/**
 * After a bundle update the unit still runs the previous core. Restart it onto
 * the pinned binary and check that the terminals, which live in their own
 * holder units, are listed again.
 */
async function reconcileVersion(options: EnsureHerdrCoreOptions, restartUnit: () => Promise<void>): Promise<void> {
  const before = await liveTerminals({ ...options, mode: { managed: false } }).catch((error: unknown) => {
    console.warn("[terminal-runtime] herdr-core terminals unreadable before its restart:", error instanceof Error ? error.name : "UnknownError");
    return [];
  });
  console.info("[terminal-runtime] herdr-core is not the pinned version; restarting its unit");
  try {
    await restartUnit();
  } catch (error: unknown) {
    console.warn("[terminal-runtime] herdr-core unit restart failed:", error instanceof Error ? error.name : "UnknownError");
    throw new HerdrCoreUnavailableError("incompatible", true);
  }
  await waitForCore(options, true);
  const after = new Set(await liveTerminals(options));
  const lost = before.filter((address) => !after.has(address)).length;
  if (lost > 0) console.error("[terminal-runtime] herdr-core restart lost terminals:", lost, "of", before.length);
}

/**
 * Returns the core's socket and version once it answers the handshake.
 * "Nothing is listening" on a managed core starts the unit, and a managed core
 * of another version is restarted once onto the pinned one. A core speaking
 * another protocol, and the owner's own core, are reported and left alone.
 */
export async function ensureHerdrCore(options: EnsureHerdrCoreOptions): Promise<HerdrCoreHandle> {
  const mode = options.mode;
  try {
    return await probe(options);
  } catch (error: unknown) {
    const failure = classify(error);
    if (!mode.managed) throw failure;
    if (failure.otherVersion && mode.restartUnit) {
      let reconcile = reconciles.get(mode);
      if (!reconcile) reconciles.set(mode, reconcile = reconcileVersion(options, mode.restartUnit));
      await reconcile;
      return probe(options);
    }
    if (failure.reason !== "not_running") throw failure;
  }
  try {
    await mode.startUnit();
  } catch (error: unknown) {
    console.warn("[terminal-runtime] herdr-core unit start failed:", error instanceof Error ? error.name : "UnknownError");
    throw new HerdrCoreUnavailableError("not_running");
  }
  return waitForCore(options);
}
