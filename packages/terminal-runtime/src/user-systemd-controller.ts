import { validateTerminalClosureIfPresent } from "./generation-closure.mjs";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod/v4";
import { TerminalRuntimeStorageError } from "./errors.js";
import { createTerminalCapacityAdmission } from "./user-systemd-capacity.js";
import { probeKeeperReadiness } from "./user-systemd-readiness.js";
import { createTerminalRuntimeEnvironment } from "./runtime-environment.js";

const execFileAsync = promisify(execFile);
const RuntimeIdSchema = z.string().regex(/^rt_[0-9a-f]{32}$/);
const GenerationSchema = z.string().regex(/^gen_[0-9a-f]{64}$/);
const DisplayNameSchema = z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const RuntimeScopeSchema = z.enum(["terminal", "workspace"]);
const DescriptorSchema = z.object({
  version: z.literal(1),
  runtimeId: RuntimeIdSchema,
  sessionName: z.string().regex(/^matrix-rt_[0-9a-f]{32}$/),
  scope: RuntimeScopeSchema,
  kind: z.enum(["shell", "agent"]),
  displayName: DisplayNameSchema,
  cwd: z.string().min(1).max(4096),
  layoutPath: z.string().min(1).max(4096),
  environmentPath: z.string().min(1).max(4096).optional(),
  generation: GenerationSchema,
  createdAt: z.iso.datetime(),
  // A durable stop intent. Cold recovery must replace this descriptor before the keeper may start it.
  hibernatedAt: z.iso.datetime().optional(),
}).strict();

export type UserSystemdTerminalDescriptor = z.infer<typeof DescriptorSchema>;

export interface UserSystemdCommandOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type UserSystemdCommandRunner = (
  command: string,
  args: string[],
  options: UserSystemdCommandOptions,
) => Promise<{ stdout: string; stderr: string }>;

/** `deadline` is an absolute epoch-ms time; every command and wait is capped to it. */
export interface UserSystemdOperationOptions {
  deadline?: number;
}

export interface CreateUserSystemdRuntimeInput {
  runtimeId: string;
  scope: "terminal" | "workspace";
  kind: "shell" | "agent";
  displayName: string;
  cwd: string;
  layoutPath: string;
  environmentPath?: string;
}

export interface UserSystemdRuntimeResult extends UserSystemdTerminalDescriptor {
  lifecycle: "running";
}

const SYSTEMCTL_TIMEOUT_MS = 10_000;
const READINESS_TIMEOUT_MS = 10_000;
const READINESS_INTERVAL_MS = 100;
const READINESS_STABILITY_MS = 250;
const INACTIVE_RECOVERY_RETRY_DELAY_MS = 250;
const MAX_RUNTIME_DESCRIPTORS = 256;
const MAX_ORPHAN_SWEEP_CANDIDATES = 32;
const MAX_ORPHAN_SWEEP_CONCURRENCY = 8;
const MAX_TERMINAL_RUNTIME_ASSET_BYTES = 256 * 1024 * 1024;
const MAX_USER_UNIT_BYTES = 64 * 1024;

function resolveWithinHome(homePath: string, requestedPath: string): string | null {
  const base = resolve(homePath);
  const target = resolve(base, requestedPath);
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
    ? target
    : null;
}

async function requireInstalledDirectory(path: string): Promise<void> {
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new TerminalRuntimeUnavailableError();
  }
}

async function requireInstalledFile(
  path: string,
  options: { executable?: boolean; maxBytes: number },
): Promise<void> {
  const stats = await lstat(path);
  if (
    !stats.isFile()
    || stats.isSymbolicLink()
    || stats.size < 1
    || stats.size > options.maxBytes
    || (options.executable === true && (stats.mode & 0o111) === 0)
  ) {
    throw new TerminalRuntimeUnavailableError();
  }
}

export async function loadInstalledTerminalRuntimeGeneration(
  appDir = "/opt/matrix/app",
  options: {
    terminalRuntimeRoot?: string;
    userUnitRoot?: string;
  } = {},
): Promise<string> {
  const markerPath = join(resolve(appDir), "TERMINAL_RUNTIME_GENERATION");
  const terminalRuntimeRoot = resolve(options.terminalRuntimeRoot ?? "/opt/matrix/terminal-runtime");
  const userUnitRoot = resolve(options.userUnitRoot ?? "/etc/systemd/user");
  try {
    const stats = await lstat(markerPath);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 256) {
      throw new TerminalRuntimeUnavailableError();
    }
    const parsed = GenerationSchema.safeParse((await readFile(markerPath, "utf8")).trim());
    if (!parsed.success) throw new TerminalRuntimeUnavailableError();

    const generationDir = join(terminalRuntimeRoot, "generations", parsed.data);
    await Promise.all([
      requireInstalledDirectory(terminalRuntimeRoot),
      requireInstalledDirectory(join(terminalRuntimeRoot, "generations")),
      requireInstalledDirectory(generationDir),
      requireInstalledDirectory(userUnitRoot),
      requireInstalledFile(join(generationDir, "zellij"), {
        executable: true,
        maxBytes: MAX_TERMINAL_RUNTIME_ASSET_BYTES,
      }),
      requireInstalledFile(join(generationDir, "matrix-terminal-user-keeper.mjs"), {
        executable: true,
        maxBytes: MAX_TERMINAL_RUNTIME_ASSET_BYTES,
      }),
      requireInstalledFile(join(generationDir, "matrix-terminal-attach.mjs"), {
        executable: true,
        maxBytes: MAX_TERMINAL_RUNTIME_ASSET_BYTES,
      }),
      requireInstalledFile(join(generationDir, "GENERATION"), { maxBytes: 256 }),
      requireInstalledFile(join(userUnitRoot, "matrix-zellij@.service"), {
        maxBytes: MAX_USER_UNIT_BYTES,
      }),
      requireInstalledFile(join(userUnitRoot, "matrix-terminal.slice"), {
        maxBytes: MAX_USER_UNIT_BYTES,
      }),
    ]);
    if ((await readFile(join(generationDir, "GENERATION"), "utf8")).trim() !== parsed.data) {
      throw new TerminalRuntimeUnavailableError();
    }
    await validateTerminalClosureIfPresent(generationDir, parsed.data);
    const currentStats = await lstat(join(terminalRuntimeRoot, "current"));
    if (!currentStats.isSymbolicLink()) throw new TerminalRuntimeUnavailableError();
    const [currentReal, generationReal] = await Promise.all([
      realpath(join(terminalRuntimeRoot, "current")),
      realpath(generationDir),
    ]);
    if (currentReal !== generationReal) throw new TerminalRuntimeUnavailableError();
    return parsed.data;
  } catch (err: unknown) {
    if (err instanceof TerminalRuntimeUnavailableError) throw err;
    throw new TerminalRuntimeUnavailableError(err);
  }
}
class InvalidTerminalRuntimeRequestError extends Error {
  constructor() {
    super("Invalid terminal runtime request");
    this.name = "InvalidTerminalRuntimeRequestError";
  }
}

class TerminalRuntimeUnavailableError extends Error {
  readonly code?: string | number;

  constructor(cause?: unknown) {
    super("Terminal runtime unavailable");
    this.name = "TerminalRuntimeUnavailableError";
    this.code = cause instanceof Error && "code" in cause
      ? (cause as NodeJS.ErrnoException & { code?: string | number }).code
      : undefined;
    this.cause = cause;
  }
}

class TerminalRuntimeIdentityExistsError extends Error {
  constructor() {
    super("Terminal runtime identity already exists");
    this.name = "TerminalRuntimeIdentityExistsError";
  }
}

const defaultRunCommand: UserSystemdCommandRunner = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: options.cwd,
    env: options.env,
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  return { stdout, stderr };
};

function isErrnoCode(err: unknown, code: string): boolean {
  return err instanceof Error
    && "code" in err
    && (err as NodeJS.ErrnoException).code === code;
}

function pathIsWithin(base: string, candidate: string): boolean {
  const rel = relative(base, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function validateOwnedPath(
  homePath: string,
  requestedPath: string,
  expected: "directory" | "file",
): Promise<string> {
  const lexical = resolveWithinHome(homePath, requestedPath);
  if (!lexical) throw new InvalidTerminalRuntimeRequestError();
  try {
    const [homeReal, targetReal, stats] = await Promise.all([
      realpath(homePath),
      realpath(lexical),
      lstat(lexical),
    ]);
    if (!pathIsWithin(homeReal, targetReal) || stats.isSymbolicLink()) {
      throw new InvalidTerminalRuntimeRequestError();
    }
    if (expected === "directory" ? !stats.isDirectory() : !stats.isFile()) {
      throw new InvalidTerminalRuntimeRequestError();
    }
    return lexical;
  } catch (err: unknown) {
    if (err instanceof InvalidTerminalRuntimeRequestError) throw err;
    throw new InvalidTerminalRuntimeRequestError();
  }
}

function descriptorIdentityMatches(
  left: UserSystemdTerminalDescriptor,
  right: UserSystemdTerminalDescriptor,
): boolean {
  return left.version === right.version
    && left.runtimeId === right.runtimeId
    && left.sessionName === right.sessionName
    && left.scope === right.scope
    && left.kind === right.kind
    && left.displayName === right.displayName
    && left.cwd === right.cwd
    && left.layoutPath === right.layoutPath
    && left.environmentPath === right.environmentPath
    && left.generation === right.generation;
}

async function writeDescriptorExclusive(
  path: string,
  descriptor: UserSystemdTerminalDescriptor,
): Promise<UserSystemdTerminalDescriptor> {
  const directory = dirname(path);
  const tempPath = join(directory, `.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(tempPath, `${JSON.stringify(descriptor, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    try {
      await link(tempPath, path);
      return descriptor;
    } catch (err: unknown) {
      if (!isErrnoCode(err, "EEXIST")) throw err;
      const stats = await lstat(path);
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 64 * 1024) {
        throw new TerminalRuntimeIdentityExistsError();
      }
      let parsedExisting: unknown;
      try {
        parsedExisting = JSON.parse(await readFile(path, "utf8"));
      } catch (err: unknown) {
        if (err instanceof SyntaxError) throw new TerminalRuntimeIdentityExistsError();
        throw err;
      }
      const existing = DescriptorSchema.safeParse(parsedExisting);
      if (!existing.success || !descriptorIdentityMatches(existing.data, descriptor)) {
        throw new TerminalRuntimeIdentityExistsError();
      }
      return existing.data;
    }
  } catch (error: unknown) {
    if (error instanceof TerminalRuntimeIdentityExistsError) throw error;
    throw new TerminalRuntimeStorageError(error);
  } finally {
    await rm(tempPath, { force: true }).catch((err: unknown) => {
      if (!isErrnoCode(err, "ENOENT")) {
        console.warn("[terminal-runtime] failed to remove descriptor temp file");
      }
    });
  }
}

async function writeDescriptorAtomic(
  path: string,
  descriptor: UserSystemdTerminalDescriptor,
): Promise<void> {
  const directory = dirname(path);
  const tempPath = join(directory, `.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(tempPath, `${JSON.stringify(descriptor, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await rename(tempPath, path);
  } catch (err: unknown) {
    await rm(tempPath, { force: true }).catch((cleanupErr: unknown) => {
      if (!isErrnoCode(cleanupErr, "ENOENT")) {
        console.warn("[terminal-runtime] failed to remove descriptor temp file");
      }
    });
    throw new TerminalRuntimeStorageError(err);
  }
}

function unitName(runtimeId: string): string {
  return `matrix-zellij@${RuntimeIdSchema.parse(runtimeId)}.service`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

/** A command timeout capped to the caller's deadline; an expired deadline fails before spawning. */
function boundedTimeout(defaultMs: number, deadline?: number): number {
  if (deadline === undefined) return defaultMs;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new TerminalRuntimeUnavailableError();
  return Math.min(defaultMs, remaining);
}

async function waitWithinDeadline(wait: Promise<void>, deadline?: number): Promise<void> {
  if (deadline === undefined) return wait;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      wait,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TerminalRuntimeUnavailableError()), Math.max(0, deadline - Date.now()));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isMissingZellijSessionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const commandError = error as Error & { stderr?: unknown; stdout?: unknown };
  const diagnostics = [commandError.stderr, commandError.stdout]
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  return /(?:no active zellij sessions found|\bsession\b.*\b(?:not found|does not exist)\b)/i
    .test(diagnostics);
}

export function createUserSystemdTerminalRuntime(options: {
  homePath: string;
  uid?: number;
  env?: NodeJS.ProcessEnv;
  generation: string;
  terminalRuntimeRoot?: string;
  runCommand?: UserSystemdCommandRunner;
  readinessProbe?: (descriptor: UserSystemdTerminalDescriptor, options?: { timeoutMs?: number }) => Promise<boolean>;
  now?: () => string;
  readinessTimeoutMs?: number;
  readinessStabilityMs?: number;
  capacityAdmission?: (runtimeId: string) => Promise<void>;
  generationLockHelperPath?: string;
  removePath?: (path: string) => Promise<void>;
}) {
  const homePath = resolve(options.homePath);
  const uid = options.uid ?? process.getuid?.();
  const admitCapacity = options.capacityAdmission ?? createTerminalCapacityAdmission({
    root: `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/matrix.slice/matrix-terminal.slice`,
  });
  const generation = GenerationSchema.parse(options.generation);
  const terminalRuntimeRoot = resolve(options.terminalRuntimeRoot ?? "/opt/matrix/terminal-runtime");
  const runCommand = options.runCommand ?? defaultRunCommand;
  const now = options.now ?? (() => new Date().toISOString());
  const descriptorRoot = join(homePath, "system", "terminal-runtimes");
  const generationLockHelperPath = options.generationLockHelperPath;
  const removePath = options.removePath ?? ((path: string) => rm(path, { force: true }));
  const readinessStabilityMs = options.readinessStabilityMs
    ?? (options.readinessProbe ? 0 : READINESS_STABILITY_MS);
  let mutationTail = Promise.resolve();
  if (uid == null) throw new TerminalRuntimeUnavailableError();
  const systemdEnv: NodeJS.ProcessEnv = options.env ?? createTerminalRuntimeEnvironment({
    homePath,
    uid,
  });

  async function withCrossProcessGenerationLock<T>(operation: () => Promise<T>, deadline?: number): Promise<T> {
    if (!generationLockHelperPath) return operation();
    await ensureDescriptorRoot();
    const lockTimeoutMs = boundedTimeout(SYSTEMCTL_TIMEOUT_MS, deadline);
    const child = spawn("python3", [generationLockHelperPath, "--lock", descriptorRoot], {
      cwd: homePath,
      env: systemdEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
    });
    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        const timeout = setTimeout(() => rejectReady(new TerminalRuntimeUnavailableError()), lockTimeoutMs);
        timeout.unref?.();
        const cleanup = () => {
          clearTimeout(timeout);
          child.stdout.off("data", onData);
          child.off("error", onError);
          child.off("exit", onExit);
        };
        const onData = (chunk: Buffer) => {
          if (chunk.toString("utf8") !== "locked\n") return;
          cleanup();
          resolveReady();
        };
        const onError = (err: Error) => {
          cleanup();
          rejectReady(new TerminalRuntimeUnavailableError(err));
        };
        const onExit = () => {
          cleanup();
          rejectReady(new TerminalRuntimeUnavailableError(new Error(stderr || "generation lock exited")));
        };
        child.stdout.on("data", onData);
        child.once("error", onError);
        child.once("exit", onExit);
      });
      return await operation();
    } finally {
      child.stdin.end();
      await new Promise<void>((resolveExit) => {
        if (child.exitCode !== null) return resolveExit();
        // A bounded caller kills the helper at its deadline; the lock dies with it.
        const exitTimeoutMs = deadline === undefined
          ? SYSTEMCTL_TIMEOUT_MS
          : Math.max(0, Math.min(SYSTEMCTL_TIMEOUT_MS, deadline - Date.now()));
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          resolveExit();
        }, exitTimeoutMs);
        timeout.unref?.();
        child.once("exit", () => {
          clearTimeout(timeout);
          resolveExit();
        });
      });
    }
  }

  async function withMutationLock<T>(operation: () => Promise<T>, deadline?: number): Promise<T> {
    const previous = mutationTail;
    let release!: () => void;
    const held = new Promise<void>((resolveRelease) => {
      release = resolveRelease;
    });
    // Later callers wait for both, so one that gives up at its deadline never
    // lets the next one in while `previous` still holds the lock.
    mutationTail = previous.then(() => held);
    try {
      await waitWithinDeadline(previous, deadline);
      return await withCrossProcessGenerationLock(operation, deadline);
    } finally {
      release();
    }
  }

  async function ensureDescriptorRoot(): Promise<void> {
    try {
      await mkdir(descriptorRoot, { recursive: true, mode: 0o700 });
      const [homeReal, descriptorReal, stats] = await Promise.all([
        realpath(homePath),
        realpath(descriptorRoot),
        lstat(descriptorRoot),
      ]);
      if (!stats.isDirectory() || stats.isSymbolicLink() || !pathIsWithin(homeReal, descriptorReal)) {
        throw new TerminalRuntimeStorageError(undefined, "Invalid terminal runtime request");
      }
      await access(descriptorRoot, constants.R_OK | constants.X_OK);
    } catch (err: unknown) {
      if (err instanceof TerminalRuntimeStorageError) throw err;
      throw new TerminalRuntimeStorageError(err);
    }
  }

  async function defaultReadinessProbe(
    descriptor: UserSystemdTerminalDescriptor,
    probeOptions: { timeoutMs?: number } = {},
  ): Promise<boolean> {
    const timeoutMs = Math.min(2_000, probeOptions.timeoutMs ?? 2_000);
    const ready = await probeKeeperReadiness({ descriptor, terminalRuntimeRoot, homePath,
      env: systemdEnv, runCommand, timeoutMs });
    if (ready !== null) return ready;
    const zellijPath = join(terminalRuntimeRoot, "generations", descriptor.generation, "zellij");
    try {
      const { stdout } = await runCommand(zellijPath, ["list-sessions", "--no-formatting"], {
        cwd: descriptor.cwd,
        env: systemdEnv,
        timeoutMs,
      });
      return stdout.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[0] === descriptor.sessionName);
    } catch (err: unknown) {
      if (err instanceof Error) return false;
      throw err;
    }
  }

  const readinessProbe = options.readinessProbe ?? defaultReadinessProbe;

  async function waitUntilReady(descriptor: UserSystemdTerminalDescriptor, operationDeadline?: number): Promise<void> {
    const deadline = Math.min(
      Date.now() + (options.readinessTimeoutMs ?? READINESS_TIMEOUT_MS),
      operationDeadline ?? Number.POSITIVE_INFINITY,
    );
    const probe = () => readinessProbe(descriptor, { timeoutMs: boundedTimeout(2_000, operationDeadline) });
    do {
      if (await probe()) {
        if (readinessStabilityMs <= 0) return;
        await delay(boundedTimeout(readinessStabilityMs, operationDeadline));
        if (await probe()) return;
        throw new TerminalRuntimeUnavailableError();
      }
      await delay(READINESS_INTERVAL_MS);
    } while (Date.now() < deadline);
    throw new TerminalRuntimeUnavailableError();
  }

  async function runSystemctl(args: string[], deadline?: number): Promise<{ stdout: string; stderr: string }> {
    const timeoutMs = boundedTimeout(SYSTEMCTL_TIMEOUT_MS, deadline);
    try {
      return await runCommand("systemctl", ["--user", ...args], {
        cwd: homePath,
        env: systemdEnv,
        timeoutMs,
      });
    } catch (err: unknown) {
      throw new TerminalRuntimeUnavailableError(err);
    }
  }

  async function readDescriptor(runtimeId: string): Promise<UserSystemdTerminalDescriptor | null> {
    const parsed = RuntimeIdSchema.safeParse(runtimeId);
    if (!parsed.success) throw new InvalidTerminalRuntimeRequestError();
    await ensureDescriptorRoot();
    const path = join(descriptorRoot, `${parsed.data}.json`);
    try {
      const stats = await lstat(path);
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 64 * 1024) {
        throw new InvalidTerminalRuntimeRequestError();
      }
      const descriptor = DescriptorSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
      if (!descriptor.success || descriptor.data.runtimeId !== parsed.data) {
        throw new InvalidTerminalRuntimeRequestError();
      }
      return descriptor.data;
    } catch (err: unknown) {
      if (isErrnoCode(err, "ENOENT")) return null;
      if (err instanceof InvalidTerminalRuntimeRequestError) throw err;
      if (err instanceof SyntaxError) throw new InvalidTerminalRuntimeRequestError();
      // Recheck the shared root in case it changed during the descriptor read.
      await ensureDescriptorRoot();
      throw new TerminalRuntimeUnavailableError(err);
    }
  }

  async function listDescriptors(): Promise<UserSystemdTerminalDescriptor[]> {
    await ensureDescriptorRoot();
    let entries;
    try {
      entries = await readdir(descriptorRoot, { withFileTypes: true });
    } catch (err: unknown) {
      if (isErrnoCode(err, "ENOENT")) return [];
      throw new TerminalRuntimeStorageError(err);
    }
    const descriptors: UserSystemdTerminalDescriptor[] = [];
    const descriptorEntries = entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && /^rt_[0-9a-f]{32}\.json$/.test(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (descriptorEntries.length > MAX_RUNTIME_DESCRIPTORS) {
      throw new TerminalRuntimeUnavailableError();
    }
    for (const entry of descriptorEntries) {
      try {
        const descriptor = await readDescriptor(entry.name.slice(0, -".json".length));
        if (descriptor) descriptors.push(descriptor);
      } catch (err: unknown) {
        if (!(err instanceof InvalidTerminalRuntimeRequestError)) throw err;
        console.warn("[terminal-runtime] ignoring an invalid runtime descriptor");
      }
    }
    return descriptors;
  }

  async function isRunning(runtimeId: string, deadline?: number): Promise<boolean> {
    const parsed = RuntimeIdSchema.safeParse(runtimeId);
    if (!parsed.success) throw new InvalidTerminalRuntimeRequestError();
    try {
      const { stdout } = await runSystemctl(["is-active", unitName(parsed.data)], deadline);
      return stdout.trim() === "active";
    } catch (err: unknown) {
      const code: unknown = err instanceof Error && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
      if (code === 3 || code === 4 || code === "3" || code === "4") return false;
      throw err;
    }
  }

  /**
   * A deadline kills the `systemctl` client at that time. systemd may still
   * finish the queued start job; the next attempt observes its result.
   */
  async function startInterruptedRuntime(descriptor: UserSystemdTerminalDescriptor, deadline?: number): Promise<void> {
    try { await admitCapacity(descriptor.runtimeId); }
    catch (error: unknown) { throw new TerminalRuntimeUnavailableError(error); }
    await runSystemctl(["start", unitName(descriptor.runtimeId)], deadline);
    try {
      await waitUntilReady(descriptor, deadline);
      return;
    } catch (err: unknown) {
      if (!(err instanceof TerminalRuntimeUnavailableError) || await isRunning(descriptor.runtimeId, deadline)) {
        throw err;
      }
    }
    await deleteExactZellijSession(descriptor, deadline);
    await delay(boundedTimeout(INACTIVE_RECOVERY_RETRY_DELAY_MS, deadline));
    await runSystemctl(["start", unitName(descriptor.runtimeId)], deadline);
    await waitUntilReady(descriptor, deadline);
  }

  async function isSettledInactive(runtimeId: string, deadline?: number): Promise<boolean> {
    try {
      const { stdout } = await runSystemctl(["is-active", unitName(runtimeId)], deadline);
      return ["inactive", "failed", "unknown"].includes(stdout.trim());
    } catch (error: unknown) {
      // execFile rejects the normal systemctl inactive result (exit 3).
      // runSystemctl wraps it for safe outward errors; inspect the retained
      // cause here rather than losing the state output at that boundary.
      const commandError = error instanceof TerminalRuntimeUnavailableError ? error.cause : error;
      if (!(commandError instanceof Error && "code" in commandError)) throw error;
      if (commandError.code === 4 || commandError.code === "4") return true;
      if ((commandError.code === 3 || commandError.code === "3") && "stdout" in commandError && typeof commandError.stdout === "string") {
        return ["inactive", "failed"].includes(commandError.stdout.trim());
      }
      throw error;
    }
  }

  async function deleteExactZellijSession(descriptor: UserSystemdTerminalDescriptor, deadline?: number): Promise<void> {
    const zellijPath = join(terminalRuntimeRoot, "generations", descriptor.generation, "zellij");
    const timeoutMs = boundedTimeout(SYSTEMCTL_TIMEOUT_MS, deadline);
    try {
      await runCommand(zellijPath, ["delete-session", descriptor.sessionName, "--force"], {
        cwd: descriptor.cwd,
        env: systemdEnv,
        timeoutMs,
      });
    } catch (err: unknown) {
      if (!isMissingZellijSessionFailure(err)) throw new TerminalRuntimeUnavailableError(err);
    }
  }

  return {
    /**
     * Starts the owner's herdr-core unit (spec 2772 A1). Never required for
     * Zellij terminals: a missing or failing unit only marks herdr unready.
     * `restart` replaces a core left running by the previous bundle; the
     * unit's KillMode=process leaves the terminals' holder units running.
     */
    async startHerdrCore(restart = false): Promise<void> {
      await runSystemctl(restart ? ["restart", "matrix-herdr-core.service"] : ["start", "--no-block", "matrix-herdr-core.service"]);
    },

    async stopZellijUnits(): Promise<void> {
      await withMutationLock(async () => {
        const descriptors = await listDescriptors();
        const units = descriptors.filter((descriptor) => descriptor.scope === "workspace")
          .map((descriptor) => unitName(descriptor.runtimeId));
        if (units.length > 0) await runSystemctl(["stop", ...units]);
      });
    },

    async assertInstallationReady(): Promise<void> {
      const { stdout } = await runSystemctl([
        "list-unit-files",
        "matrix-zellij@.service",
        "matrix-terminal.slice",
        "--no-legend",
        "--no-pager",
      ]);
      const loadedUnits = stdout
        .split(/\r?\n/)
        .map((line) => line.trim().split(/\s+/)[0]);
      if (
        !loadedUnits.includes("matrix-zellij@.service")
        || !loadedUnits.includes("matrix-terminal.slice")
      ) {
        throw new TerminalRuntimeUnavailableError();
      }
    },

    async create(
      input: CreateUserSystemdRuntimeInput,
      recovery: { replaceInactiveWorkspace?: boolean } & UserSystemdOperationOptions = {},
    ): Promise<UserSystemdRuntimeResult> {
      const { deadline } = recovery;
      const parsed = z.object({
        runtimeId: RuntimeIdSchema,
        scope: RuntimeScopeSchema,
        kind: z.enum(["shell", "agent"]),
        displayName: DisplayNameSchema,
        cwd: z.string().min(1).max(4096),
        layoutPath: z.string().min(1).max(4096),
        environmentPath: z.string().min(1).max(4096).optional(),
      }).strict().safeParse(input);
      if (!parsed.success) throw new InvalidTerminalRuntimeRequestError();
      const [cwd, layoutPath, environmentPath] = await Promise.all([
        validateOwnedPath(homePath, parsed.data.cwd, "directory"),
        validateOwnedPath(homePath, parsed.data.layoutPath, "file"),
        parsed.data.environmentPath
          ? validateOwnedPath(homePath, parsed.data.environmentPath, "file")
          : Promise.resolve(undefined),
      ]);
      const descriptor = DescriptorSchema.parse({
        version: 1,
        runtimeId: parsed.data.runtimeId,
        sessionName: `matrix-${parsed.data.runtimeId}`,
        scope: parsed.data.scope,
        kind: parsed.data.kind,
        displayName: parsed.data.displayName,
        cwd,
        layoutPath,
        ...(environmentPath ? { environmentPath } : {}),
        generation,
        createdAt: now(),
      });
      return withMutationLock(async () => {
        const descriptors = await listDescriptors();
        if (descriptors.some((entry) => (
          entry.runtimeId !== descriptor.runtimeId
          && entry.scope === descriptor.scope
          && entry.displayName === descriptor.displayName
        ))) {
          throw new TerminalRuntimeIdentityExistsError();
        }
        if (
          descriptors.length >= MAX_RUNTIME_DESCRIPTORS
          && !descriptors.some((entry) => entry.runtimeId === descriptor.runtimeId)
        ) {
          throw new TerminalRuntimeUnavailableError();
        }
        const path = join(descriptorRoot, `${descriptor.runtimeId}.json`);
        const existing = descriptors.find((entry) => entry.runtimeId === descriptor.runtimeId);
        let persisted: UserSystemdTerminalDescriptor;
        if (recovery.replaceInactiveWorkspace && existing) {
          if (existing.scope !== "workspace" || descriptor.scope !== "workspace"
            || existing.displayName !== descriptor.displayName || existing.cwd !== descriptor.cwd
            || existing.kind !== descriptor.kind || !await isSettledInactive(descriptor.runtimeId, deadline)) {
            throw new TerminalRuntimeUnavailableError();
          }
          await deleteExactZellijSession(existing, deadline);
          await writeDescriptorAtomic(path, descriptor);
          // Superseded OS-generated launch files are no longer referenced by the durable descriptor.
          // Never remove user layouts, shared environment files, or any conversation/workspace data.
          for (const [oldPath, nextPath, root, extension] of [
            [existing.layoutPath, descriptor.layoutPath, join(homePath, "system", "zellij", "runtime-layouts"), ".kdl"],
            [existing.environmentPath, descriptor.environmentPath, join(descriptorRoot, "env"), ".json"],
          ]) {
            if (!oldPath || oldPath === nextPath || dirname(oldPath) !== root
              || !basename(oldPath).startsWith(`${descriptor.runtimeId}-`) || !oldPath.endsWith(extension!)) continue;
            try { await removePath(oldPath); }
            catch (cleanupError: unknown) {
              console.warn("[terminal-runtime] superseded launch cleanup deferred", {
                errorType: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
              });
            }
          }
          persisted = descriptor;
        } else {
          persisted = await writeDescriptorExclusive(path, descriptor);
        }
        await startInterruptedRuntime(persisted, deadline);
        return { ...persisted, lifecycle: "running" };
      }, deadline);
    },

    async start(runtimeId: string, startOptions: UserSystemdOperationOptions = {}): Promise<UserSystemdRuntimeResult> {
      const { deadline } = startOptions;
      return withMutationLock(async () => {
        const descriptor = await readDescriptor(runtimeId);
        if (!descriptor) throw new InvalidTerminalRuntimeRequestError();
        if (descriptor.hibernatedAt) throw new TerminalRuntimeUnavailableError();
        await startInterruptedRuntime(descriptor, deadline);
        return { ...descriptor, lifecycle: "running" };
      }, deadline);
    },

    get(runtimeId: string): Promise<UserSystemdTerminalDescriptor | null> {
      return readDescriptor(runtimeId);
    },

    async list(input: {
      scope?: "terminal" | "workspace";
      kind?: "shell" | "agent";
      runningOnly?: boolean;
    } = {}): Promise<UserSystemdTerminalDescriptor[]> {
      let descriptors = await listDescriptors();
      if (input.scope) descriptors = descriptors.filter((entry) => entry.scope === input.scope);
      if (input.kind) descriptors = descriptors.filter((entry) => entry.kind === input.kind);
      if (input.runningOnly) {
        const running: UserSystemdTerminalDescriptor[] = [];
        for (let index = 0; index < descriptors.length; index += 8) {
          const batch = descriptors.slice(index, index + 8);
          const results = await Promise.all(batch.map(async (entry) => ({
            entry,
            running: await isRunning(entry.runtimeId),
          })));
          running.push(...results.filter((result) => result.running).map((result) => result.entry));
        }
        descriptors = running;
      }
      return descriptors;
    },

    async findByDisplayName(
      scope: "terminal" | "workspace",
      displayName: string,
    ): Promise<UserSystemdTerminalDescriptor | null> {
      const parsedScope = RuntimeScopeSchema.safeParse(scope);
      const parsedName = DisplayNameSchema.safeParse(displayName);
      if (!parsedScope.success || !parsedName.success) throw new InvalidTerminalRuntimeRequestError();
      return (await listDescriptors()).find((entry) => (
        entry.scope === parsedScope.data && entry.displayName === parsedName.data
      )) ?? null;
    },

    isRunning,

    // Hibernation is not session deletion: keep the descriptor, owner files and worktree leases.
    async hibernateWorkspace(runtimeId: string, expected?: Pick<UserSystemdTerminalDescriptor, "createdAt" | "layoutPath">): Promise<{ ok: true }> {
      return withMutationLock(async () => {
        const descriptor = await readDescriptor(runtimeId);
        if (!descriptor || descriptor.scope !== "workspace" || !/^sess_[A-Za-z0-9_-]+$/.test(descriptor.displayName)) {
          throw new InvalidTerminalRuntimeRequestError();
        }
        if (expected && (descriptor.createdAt !== expected.createdAt || descriptor.layoutPath !== expected.layoutPath)) {
          throw new TerminalRuntimeUnavailableError();
        }
        if (!descriptor.hibernatedAt) {
          await writeDescriptorAtomic(join(descriptorRoot, `${descriptor.runtimeId}.json`), { ...descriptor, hibernatedAt: now() });
        }
        await runSystemctl(["stop", unitName(descriptor.runtimeId)]);
        if (!await isSettledInactive(descriptor.runtimeId)) throw new TerminalRuntimeUnavailableError();
        // Remove only Zellij's exited runtime snapshot, preventing resurrection of the old prompt.
        await deleteExactZellijSession(descriptor);
        return { ok: true };
      });
    },

    async renameDisplayName(runtimeId: string, displayName: string): Promise<UserSystemdTerminalDescriptor> {
      const parsedName = DisplayNameSchema.safeParse(displayName);
      if (!parsedName.success) throw new InvalidTerminalRuntimeRequestError();
      return withMutationLock(async () => {
        const existing = await readDescriptor(runtimeId);
        if (!existing || existing.scope !== "terminal") throw new InvalidTerminalRuntimeRequestError();
        const conflict = (await listDescriptors()).some((entry) => (
          entry.scope === "terminal"
          && entry.runtimeId !== existing.runtimeId
          && entry.displayName === parsedName.data
        ));
        if (conflict) throw new TerminalRuntimeIdentityExistsError();
        const next = DescriptorSchema.parse({ ...existing, displayName: parsedName.data });
        await writeDescriptorAtomic(join(descriptorRoot, `${existing.runtimeId}.json`), next);
        return next;
      });
    },

    async delete(runtimeId: string): Promise<{ ok: true }> {
      const parsed = RuntimeIdSchema.safeParse(runtimeId);
      if (!parsed.success) throw new InvalidTerminalRuntimeRequestError();
      return withMutationLock(async () => {
        const descriptor = await readDescriptor(parsed.data);
        await runSystemctl(["stop", unitName(parsed.data)]);
        try {
          if (descriptor) await deleteExactZellijSession(descriptor);
          const generatedLayoutRoot = join(homePath, "system", "zellij", "runtime-layouts");
          const generatedEnvironmentRoot = join(descriptorRoot, "env");
          if (
            descriptor?.environmentPath
            && dirname(descriptor.environmentPath) === generatedEnvironmentRoot
            && basename(descriptor.environmentPath).startsWith(`${descriptor.runtimeId}-`)
            && basename(descriptor.environmentPath).endsWith(".json")
          ) {
            await removePath(descriptor.environmentPath);
          }
          if (
            descriptor
            && dirname(descriptor.layoutPath) === generatedLayoutRoot
            && basename(descriptor.layoutPath).startsWith(`${descriptor.runtimeId}`)
            && basename(descriptor.layoutPath).endsWith(".kdl")
          ) {
            await removePath(descriptor.layoutPath);
          }
          await removePath(join(descriptorRoot, `${parsed.data}.json`));
          await removePath(join(descriptorRoot, `${parsed.data}.ready.json`));
        } catch (err: unknown) {
          if (err instanceof TerminalRuntimeUnavailableError) throw err;
          throw new TerminalRuntimeUnavailableError(err);
        }
        return { ok: true };
      });
    },

    async sweepOrphanedSessions(): Promise<{ scanned: number; deleted: number; failed: number }> {
      return withMutationLock(async () => {
        const descriptors = await listDescriptors();
        const retained = new Set(descriptors.map((descriptor) => descriptor.sessionName));
        const zellijPath = join(terminalRuntimeRoot, "generations", generation, "zellij");
        let stdout: string;
        try {
          const result = await runCommand(zellijPath, ["list-sessions", "--no-formatting"], {
            cwd: homePath,
            env: systemdEnv,
            timeoutMs: SYSTEMCTL_TIMEOUT_MS,
          });
          stdout = result.stdout;
        } catch (err: unknown) {
          console.warn("[terminal-runtime] orphan sweep list failed:", err instanceof Error ? err.name : "UnknownError");
          return { scanned: 0, deleted: 0, failed: 1 };
        }
        const candidates = stdout
          .split(/\r?\n/)
          .filter((line) => /\bEXITED\b/i.test(line))
          .map((line) => line.trim().split(/\s+/)[0])
          .filter((name) => /^matrix-rt_[0-9a-f]{32}$/.test(name) && !retained.has(name))
          .slice(0, MAX_ORPHAN_SWEEP_CANDIDATES);
        if (candidates.length > 0) {
          console.info("[terminal-runtime]", {
            event: "terminal.runtime.orphan.detected",
            count: candidates.length,
          });
        }
        let deleted = 0;
        let failed = 0;
        for (let start = 0; start < candidates.length; start += MAX_ORPHAN_SWEEP_CONCURRENCY) {
          const outcomes = await Promise.all(
            candidates.slice(start, start + MAX_ORPHAN_SWEEP_CONCURRENCY).map(async (sessionName) => {
              try {
                await runCommand(zellijPath, ["delete-session", sessionName, "--force"], {
                  cwd: homePath,
                  env: systemdEnv,
                  timeoutMs: SYSTEMCTL_TIMEOUT_MS,
                });
                console.info("[terminal-runtime]", {
                  event: "terminal.runtime.orphan.deleted",
                  sessionName,
                });
                return "deleted" as const;
              } catch (err: unknown) {
                const code: unknown = err instanceof Error && "code" in err
                  ? (err as { code?: unknown }).code
                  : undefined;
                if (code === 2 || code === "2") return "deleted" as const;
                console.warn("[terminal-runtime]", {
                  event: "terminal.runtime.orphan.failed",
                  sessionName,
                  error: err instanceof Error ? err.name : "UnknownError",
                });
                return "failed" as const;
              }
            }),
          );
          deleted += outcomes.filter((outcome) => outcome === "deleted").length;
          failed += outcomes.filter((outcome) => outcome === "failed").length;
        }
        return { scanned: candidates.length, deleted, failed };
      });
    },
  };
}
