import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  lstat,
  mkdir,
  opendir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
  constants,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { createConnection } from "node:net";
import {
  RuntimeHandleSchema,
  ScopeHandleSchema,
  ScopeRuntimeBotWorkerReplySchema,
  ScopeRuntimeResponseSchema,
  WorkspaceMountIdentitySchema,
  type ScopeRuntimeBotCommand,
  type ScopeRuntimeBotWorkerReply,
  type ScopeRuntimeIdentity,
  type ScopeRuntimeLaunchBinding,
} from "./protocol.js";
import {
  BOT_RUNTIME_ENTRY,
  SCOPE_RUNTIME_BOT_ADAPTER_ID,
  SCOPE_RUNTIME_BOT_HARNESS_VERSION,
  SCOPE_RUNTIME_BOT_PROFILE_ID,
  SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID,
  piProfileIdentity,
  isBotAdapter,
  materializeBotSystemdProperties,
  type ScopeRuntimeBotProfilePaths,
} from "./bot-profile.js";
import {
  FIXED_SYSTEMD_ENVIRONMENT,
  SCOPE_RUNTIME_CODEX_VERSION,
  SCOPE_RUNTIME_HARNESS_VERSION,
  SCOPE_RUNTIME_PROFILE_DIGEST,
  SCOPE_RUNTIME_PROFILE_ID,
  SCOPE_RUNTIME_PROFILE_VERSION,
  materializeFixedSystemdProperties,
  type ScopeRuntimeProfilePaths,
} from "./profile.js";
import type {
  ScopeRuntimeLaunchRequest,
  ScopeRuntimeLauncher,
  ScopeRuntimeReconciledRuntime,
} from "./supervisor.js";
import { SCOPE_RUNTIME_CODEX_EXECUTABLE, scopeRuntimeWorkerFailureForExitCode } from "./worker-common.js";
import {
  SCOPE_RUNTIME_SANDBOX_CAPABILITY,
  assertSandboxEnvironment,
  buildSandboxSystemdProperties,
  validateSandboxMountSources,
} from "./sandbox.js";

import { resolveManagedPiMountSources } from "./registered-project-preflight.js";
import { stopSystemdRuntime, type SystemdStopInspection } from "./systemd-stop.js";
import { boundRunKey, createBoundRunStore, sameRuntimeIdentity } from "./bound-run-store.js";
import { createSubmissionEvidence, hasSubmissionWitness } from "./submission-witness.js";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 10_000;
const COMMAND_MAX_BUFFER_BYTES = 64 * 1024;
const UNIT_PREFIX = "matrix-scope-runtime-";
const READINESS_RELATIVE_PATH = "run/matrix-scope-readiness/ready";
const PROVENANCE_FILE = "provenance.json";
const MAX_RECONCILED_ENTRIES = 128;
const MAX_PROVENANCE_BYTES = 2_048;
const EXECUTION_GENERATION = /^(0|[1-9][0-9]{0,19})$/;
const WORKER_SOCKET_FILE = "worker.sock";
const MAX_WORKER_FRAME_BYTES = 128 * 1024;
/** A busy bot turn ends with its caller/worker lease; controls remain bounded. */
const BOT_CONTROL_TIMEOUT_MS = 15_000;
const MAX_BOT_REPLY_FRAME_BYTES = 32 * 1024;
const BOT_WORKER_ENTRY_FILE = "bot-worker.mjs";

export interface ScopeRuntimeCommandRunner {
  (command: string, args: readonly string[]): Promise<{ stdout: string }>;
}

interface LauncherPaths {
  stateRoot: string;
  sdkDirectory: string;
  nativeDirectory: string;
  workerFile: string;
  brokerSocket: string;
  nodeBinary?: string;
  codexBinary?: string;
  /** S07: host directories under which sandbox worktrees may be bound. Empty means no sandboxed launch. */
  sandboxRoots?: readonly string[];
  /** Host directory holding the bundled bot worker; absent disables the bot profile. */
  botRuntimeDirectory?: string;
  /** Bot workspaces a `bot_agent` workload may bind; shared-chat roots never apply to bots. */
  botSandboxRoots?: readonly string[];
  /** Ordinary managed Chat roots; recipe Bot launches never use this allowlist. */
  managedPiSandboxRoots?: readonly string[];
  /** Owner home containing the registry of active folder Projects. */
  managedPiProjectHome?: string;
}

type ResolvedLauncherPaths = Required<Omit<LauncherPaths, "botRuntimeDirectory" | "managedPiProjectHome">>
  & Pick<LauncherPaths, "botRuntimeDirectory" | "managedPiProjectHome">;

function isPiLaunch(input: { profileId?: string }): boolean {
  return piProfileIdentity(input.profileId) !== undefined;
}

function unitName(runtimeHandle: string): string {
  return `${UNIT_PREFIX}${RuntimeHandleSchema.parse(runtimeHandle).slice("runtime_".length)}.service`;
}

function assertTrustedAbsolutePath(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || value.includes("\n") || value.includes("\r")) {
    throw new Error("Invalid scope runtime host path");
  }
  return value;
}

export function buildFixedSystemdRunArgs(
  input: ScopeRuntimeLaunchRequest,
  paths: ScopeRuntimeProfilePaths & { nodeBinary: string },
  options: { sandboxProperties?: readonly string[] } = {},
): string[] {
  const runtimeHandle = RuntimeHandleSchema.parse(input.runtimeHandle);
  const scopeHandle = ScopeHandleSchema.parse(input.scopeHandle);
  // The advertised sandbox workloads are exactly what this launcher can start (no PTY adapter is installed).
  if ((input.profileId !== undefined && input.profileId !== SCOPE_RUNTIME_PROFILE_ID)
    || input.workload !== "chat_ai" || !isFixedChatAdapter(input.adapterId, input.harnessVersion)) {
    throw new Error("Unsupported scope runtime adapter");
  }
  assertSandboxEnvironment(FIXED_SYSTEMD_ENVIRONMENT);
  const sandboxProperties = options.sandboxProperties ?? [];
  for (const property of sandboxProperties) {
    if (property.includes("\n") || property.includes("\0")) throw new Error("Invalid sandbox property");
  }
  const properties = materializeFixedSystemdProperties({
    scopeRoot: assertTrustedAbsolutePath(paths.scopeRoot),
    sdkDirectory: assertTrustedAbsolutePath(paths.sdkDirectory),
    nativeDirectory: assertTrustedAbsolutePath(paths.nativeDirectory),
    workerFile: assertTrustedAbsolutePath(paths.workerFile),
    brokerSocket: assertTrustedAbsolutePath(paths.brokerSocket),
    readinessFile: assertTrustedAbsolutePath(paths.readinessFile),
    commandDirectory: assertTrustedAbsolutePath(paths.commandDirectory),
  });
  return [
    `--unit=${unitName(runtimeHandle)}`,
    "--quiet",
    "--no-block",
    ...properties.map((property) => `--property=${property}`),
    ...sandboxProperties.map((property) => `--property=${property}`),
    ...FIXED_SYSTEMD_ENVIRONMENT.map((entry) => `--setenv=${entry}`),
    "--",
    "/usr/bin/env",
    "-i",
    ...FIXED_SYSTEMD_ENVIRONMENT,
    assertTrustedAbsolutePath(paths.nodeBinary),
    "/opt/matrix/scope-runtime/worker.mjs",
    runtimeHandle,
    scopeHandle,
    input.workload,
    input.adapterId,
    input.harnessVersion,
    input.executionGeneration,
  ];
}

/**
 * Shared pinned Pi worker arguments. Both trusted profiles require a sandbox;
 * the launcher selects their distinct root allowlists before building these.
 */
export function buildBotSystemdRunArgs(
  input: ScopeRuntimeLaunchRequest,
  paths: ScopeRuntimeBotProfilePaths & { nodeBinary: string },
  options: { sandboxProperties: readonly string[]; workspaceIdentity?: string },
): string[] {
  const runtimeHandle = RuntimeHandleSchema.parse(input.runtimeHandle);
  const scopeHandle = ScopeHandleSchema.parse(input.scopeHandle);
  if (!isPiLaunch(input) || input.workload !== "bot_agent" || !isBotAdapter(input.adapterId, input.harnessVersion)) {
    throw new Error("Unsupported scope runtime adapter");
  }
  if (options.sandboxProperties.length === 0) throw new Error("Bot workloads require a sandbox");
  assertSandboxEnvironment(FIXED_SYSTEMD_ENVIRONMENT);
  for (const property of options.sandboxProperties) {
    if (property.includes("\n") || property.includes("\0")) throw new Error("Invalid sandbox property");
  }
  const properties = materializeBotSystemdProperties({
    scopeRoot: assertTrustedAbsolutePath(paths.scopeRoot),
    botRuntimeDirectory: assertTrustedAbsolutePath(paths.botRuntimeDirectory),
    brokerSocket: assertTrustedAbsolutePath(paths.brokerSocket),
    readinessFile: assertTrustedAbsolutePath(paths.readinessFile),
    commandDirectory: assertTrustedAbsolutePath(paths.commandDirectory),
  });
  return [
    `--unit=${unitName(runtimeHandle)}`,
    "--quiet",
    "--no-block",
    ...properties.map((property) => `--property=${property}`),
    ...options.sandboxProperties.map((property) => `--property=${property}`),
    ...FIXED_SYSTEMD_ENVIRONMENT.map((entry) => `--setenv=${entry}`),
    "--",
    "/usr/bin/env",
    "-i",
    ...FIXED_SYSTEMD_ENVIRONMENT,
    assertTrustedAbsolutePath(paths.nodeBinary),
    BOT_RUNTIME_ENTRY,
    runtimeHandle,
    scopeHandle,
    input.workload,
    input.adapterId,
    input.harnessVersion,
    input.executionGeneration,
    ...(options.workspaceIdentity ? [WorkspaceMountIdentitySchema.parse(options.workspaceIdentity)] : []),
  ];
}

export async function defaultRunCommand(command: string, args: readonly string[]): Promise<{ stdout: string }> {
  const result = await execFileAsync(command, [...args], {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: COMMAND_MAX_BUFFER_BYTES,
    killSignal: "SIGKILL",
  });
  return { stdout: result.stdout };
}

async function assertPrivateDirectory(path: string): Promise<void> {
  const entry = await lstat(path);
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("Unsafe scope runtime state directory");
}

async function prepareRuntimeRoot(
  stateRoot: string,
  request: ScopeRuntimeLaunchRequest,
): Promise<{ root: string; readinessFile: string; commandDirectory: string }> {
  const runtimeHandle = RuntimeHandleSchema.parse(request.runtimeHandle);
  const suffix = RuntimeHandleSchema.parse(runtimeHandle).slice("runtime_".length);
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  await chmod(stateRoot, 0o700);
  await assertPrivateDirectory(stateRoot);
  const runtimesRoot = join(stateRoot, "runtimes");
  await mkdir(runtimesRoot, { recursive: true, mode: 0o700 });
  await assertPrivateDirectory(runtimesRoot);
  const runtimeRoot = join(runtimesRoot, suffix);
  await mkdir(runtimeRoot, { mode: 0o700 });
  await assertPrivateDirectory(runtimeRoot);
  const root = join(runtimeRoot, "root");
  await mkdir(root, { mode: 0o755 });
  await chmod(root, 0o755);
  const commandDirectory = join(runtimeRoot, "command");
  await mkdir(commandDirectory, { mode: 0o733 });
  await chmod(commandDirectory, 0o733);
  const bot = isPiLaunch(request);
  const mountPoints = bot
    ? ["opt/matrix/scope-sdk/bot-runtime"]
    : ["opt/matrix/scope-sdk/native", "opt/matrix/scope-sdk/sdk", "opt/matrix/scope-runtime"];
  const directories = [
    "dev",
    "lib",
    "lib64",
    "opt",
    "opt/matrix",
    "opt/matrix/runtime",
    "opt/matrix/scope-sdk",
    ...mountPoints,
    "proc",
    "run",
    "run/matrix-scope",
    "run/matrix-scope-readiness",
    "sys",
    "tmp",
    "usr",
    "usr/bin",
    "usr/lib",
    "workspace",
  ];
  for (const relative of directories) {
    const directory = join(root, relative);
    await mkdir(directory, { recursive: true, mode: 0o755 });
    await chmod(directory, 0o755);
  }
  const readinessFile = join(runtimeRoot, "ready");
  const readinessHandle = await open(readinessFile, "wx", 0o622);
  await readinessHandle.close();
  await chmod(readinessFile, 0o622);
  const provenance = `${JSON.stringify({
    version: 1,
    runtimeHandle,
    ...(piProfileIdentity(request.profileId) ?? {
      profileId: SCOPE_RUNTIME_PROFILE_ID, profileVersion: SCOPE_RUNTIME_PROFILE_VERSION, profileDigest: SCOPE_RUNTIME_PROFILE_DIGEST,
    }),
    workload: request.workload,
    adapterId: request.adapterId,
    harnessVersion: request.harnessVersion,
    executionGeneration: request.executionGeneration,
    ...(request.binding ? { bindingKey: boundRunKey(request.binding) } : {}),
  })}\n`;
  if (Buffer.byteLength(provenance) > MAX_PROVENANCE_BYTES
    || !EXECUTION_GENERATION.test(request.executionGeneration)) {
    throw new Error("Invalid scope runtime provenance");
  }
  await writeFile(join(runtimeRoot, PROVENANCE_FILE), provenance, { flag: "wx", mode: 0o600 });
  const readinessTarget = join(root, READINESS_RELATIVE_PATH);
  const readinessTargetHandle = await open(readinessTarget, "wx", 0o644);
  await readinessTargetHandle.close();
  await chmod(readinessTarget, 0o644);
  if (!bot) {
    const workerTarget = join(root, "opt/matrix/scope-runtime/worker.mjs");
    const workerHandle = await open(workerTarget, "wx", 0o644);
    await workerHandle.close();
  }
  const environmentTarget = join(root, "usr/bin/env");
  const environmentHandle = await open(environmentTarget, "wx", 0o755);
  await environmentHandle.close();
  await chmod(environmentTarget, 0o755);
  const brokerTarget = join(root, "run/matrix-scope/broker.sock");
  const handle = await open(brokerTarget, "wx", 0o600);
  await handle.close();
  return { root, readinessFile, commandDirectory };
}

async function runWorkerChat(
  socketPath: string,
  input: { runtimeHandle: string; executionGeneration: string; model: string; prompt: string },
): Promise<{ text: string }> {
  const frame = `${JSON.stringify({ version: 1, type: "runtime.chat", ...input })}\n`;
  if (Buffer.byteLength(frame, "utf8") > MAX_WORKER_FRAME_BYTES) {
    throw new Error("Scope runtime Chat request exceeds capacity");
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    let response = "";
    let settled = false;
    const finish = (error?: Error, text?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve({ text: text ?? "" });
    };
    socket.setEncoding("utf8");
    socket.setTimeout(60_000, () => finish(new Error("Scope runtime Chat timed out")));
    socket.once("connect", () => socket.end(frame));
    socket.once("error", () => finish(new Error("Scope runtime worker unavailable")));
    socket.on("data", (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response, "utf8") > MAX_WORKER_FRAME_BYTES) {
        finish(new Error("Scope runtime Chat response exceeds capacity"));
      }
    });
    socket.once("end", () => {
      if (settled) return;
      try {
        const parsed = ScopeRuntimeResponseSchema.parse(JSON.parse(response.trim()));
        if (parsed.type !== "runtime.chat.result" || !parsed.ok
          || parsed.runtimeHandle !== input.runtimeHandle
          || parsed.executionGeneration !== input.executionGeneration) {
          finish(new Error("Scope runtime Chat failed"));
          return;
        }
        finish(undefined, parsed.text);
      } catch (error: unknown) {
        finish(new Error(error instanceof SyntaxError
          ? "Scope runtime Chat response is invalid"
          : "Scope runtime Chat failed"));
      }
    });
  });
}

interface HostRuntimeProvenance extends ScopeRuntimeReconciledRuntime {
  bindingKey?: string;
}

async function readRuntimeProvenance(
  runtimeRoot: string,
  runtimeHandle: string,
): Promise<HostRuntimeProvenance | undefined> {
  let handle;
  try {
    handle = await open(join(runtimeRoot, PROVENANCE_FILE), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error: unknown) {
    if (error instanceof Error && ["ENOENT", "ELOOP"].includes(
      String((error as NodeJS.ErrnoException).code),
    )) return undefined;
    throw error;
  }
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > MAX_PROVENANCE_BYTES) return undefined;
    const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const value = parsed as Record<string, unknown>;
    const pi = typeof value.profileId === "string" ? piProfileIdentity(value.profileId) : undefined;
    const bot = pi !== undefined;
    const bindingKey = Object.hasOwn(value, "bindingKey") ? value.bindingKey : undefined;
    if (Object.keys(value).length !== (bindingKey === undefined ? 9 : 10)
      || (bindingKey !== undefined && (typeof bindingKey !== "string" || !/^[a-f0-9]{64}$/.test(bindingKey)))
      || value.version !== 1
      || value.runtimeHandle !== runtimeHandle
      || value.profileId !== (pi?.profileId ?? SCOPE_RUNTIME_PROFILE_ID)
      || value.profileVersion !== (pi?.profileVersion ?? SCOPE_RUNTIME_PROFILE_VERSION)
      || value.profileDigest !== (pi?.profileDigest ?? SCOPE_RUNTIME_PROFILE_DIGEST)
      || value.workload !== (bot ? "bot_agent" : "chat_ai")
      || typeof value.adapterId !== "string"
      || typeof value.harnessVersion !== "string"
      || !(bot ? isBotAdapter : isFixedChatAdapter)(value.adapterId, value.harnessVersion)
      || typeof value.executionGeneration !== "string"
      || !EXECUTION_GENERATION.test(value.executionGeneration)) return undefined;
    return {
      runtimeHandle,
      executionGeneration: value.executionGeneration,
      ...(pi ? { profileId: pi.profileId } : {}),
      ...(typeof bindingKey === "string" ? { bindingKey } : {}),
    };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  } finally {
    await handle.close();
  }
}

function isFixedChatAdapter(adapterId: string, harnessVersion: string): boolean {
  return (adapterId === "claude-code" && harnessVersion === SCOPE_RUNTIME_HARNESS_VERSION)
    || (adapterId === "codex" && harnessVersion === SCOPE_RUNTIME_CODEX_VERSION);
}

async function validateRuntimeSources(
  paths: ResolvedLauncherPaths,
  adapterId?: string,
  runCommand?: ScopeRuntimeCommandRunner,
): Promise<{
  sdkDirectory: string;
  nativeDirectory: string;
  workerFile: string;
}> {
  const worker = await lstat(paths.workerFile);
  if (!worker.isFile() || worker.isSymbolicLink()) throw new Error("Scope runtime worker unavailable");
  const sdkDirectory = await realpath(paths.sdkDirectory);
  const nativeDirectory = await realpath(paths.nativeDirectory);
  const workerFile = await realpath(paths.workerFile);
  await access(join(sdkDirectory, "sdk.mjs"), constants.R_OK);
  await access(join(nativeDirectory, "claude"), constants.X_OK);
  await access("/usr/bin/env", constants.X_OK);
  await access(paths.nodeBinary, constants.X_OK);
  if (adapterId === "codex") await verifyCodexBinary(paths.codexBinary, runCommand ?? defaultRunCommand);
  return { sdkDirectory, nativeDirectory, workerFile };
}

/** The bundled bot worker: a real directory holding a regular entry file, never a symbolic link. */
async function validateBotRuntimeSources(paths: ResolvedLauncherPaths): Promise<{ botRuntimeDirectory: string }> {
  if (!paths.botRuntimeDirectory) throw new Error("Bot runtime is not installed");
  const botRuntimeDirectory = await realpath(paths.botRuntimeDirectory);
  const directory = await lstat(botRuntimeDirectory);
  if (!directory.isDirectory()) throw new Error("Bot runtime is unavailable");
  const entry = await lstat(join(botRuntimeDirectory, BOT_WORKER_ENTRY_FILE));
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("Bot runtime is unavailable");
  await access(join(botRuntimeDirectory, BOT_WORKER_ENTRY_FILE), constants.R_OK);
  await access("/usr/bin/env", constants.X_OK);
  await access(paths.nodeBinary, constants.X_OK);
  return { botRuntimeDirectory };
}

async function validateBrokerSocket(path: string): Promise<void> {
  const broker = await lstat(path);
  if (!broker.isSocket() || broker.isSymbolicLink()) throw new Error("Scope runtime broker unavailable");
}

async function runWorkerBotCommand(
  socketPath: string,
  input: { runtimeHandle: string; executionGeneration: string; command: ScopeRuntimeBotCommand; signal?: AbortSignal },
): Promise<ScopeRuntimeBotWorkerReply> {
  const { signal, ...request } = input;
  const frame = `${JSON.stringify({ version: 1, type: "runtime.bot", ...request })}\n`;
  if (Buffer.byteLength(frame, "utf8") > MAX_WORKER_FRAME_BYTES) {
    throw new Error("Scope runtime bot command exceeds capacity");
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    let response = "";
    let settled = false;
    const finish = (error?: Error, reply?: ScopeRuntimeBotWorkerReply) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", aborted);
      socket.destroy();
      if (error || !reply) reject(error ?? new Error("Scope runtime bot command failed"));
      else resolve(reply);
    };
    const aborted = () => finish(new Error("Scope runtime bot command cancelled"));
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted) { aborted(); return; }
    socket.setEncoding("utf8");
    socket.setTimeout(BOT_CONTROL_TIMEOUT_MS, () => finish(new Error("Scope runtime bot command timed out")));
    socket.once("connect", () => {
      if (input.command.kind === "bot.run") { socket.setTimeout(0); socket.write(frame); }
      else socket.end(frame);
    });
    socket.once("error", () => finish(new Error("Scope runtime worker unavailable")));
    socket.once("close", () => finish(new Error("Scope runtime worker disconnected")));
    socket.on("data", (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response, "utf8") > MAX_BOT_REPLY_FRAME_BYTES) {
        finish(new Error("Scope runtime bot reply exceeds capacity"));
      }
    });
    socket.once("end", () => {
      try {
        finish(undefined, ScopeRuntimeBotWorkerReplySchema.parse(JSON.parse(response.trim())));
      } catch (error: unknown) {
        finish(new Error(error instanceof SyntaxError
          ? "Scope runtime bot reply is invalid"
          : "Scope runtime bot command failed"));
      }
    });
  });
}

async function verifyCodexBinary(
  codexBinary: string,
  runCommand: ScopeRuntimeCommandRunner,
): Promise<void> {
  await access(codexBinary, constants.X_OK);
  const resolved = await realpath(codexBinary);
  const trustedRoot = `${dirname(dirname(codexBinary))}/`;
  if (!resolved.startsWith(trustedRoot)) throw new Error("Codex scope harness path is untrusted");
  const result = await runCommand(codexBinary, ["--version"]);
  if (result.stdout.trim() !== `codex-cli ${SCOPE_RUNTIME_CODEX_VERSION}`) {
    throw new Error("Codex scope harness version is unverified");
  }
}

function inactiveUnitError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code: unknown = (error as { code?: unknown }).code;
  return code === 3 || code === 4;
}

async function waitUntilActive(runCommand: ScopeRuntimeCommandRunner, name: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await runCommand("/usr/bin/systemctl", ["is-active", "--quiet", name]);
      return;
    } catch (error: unknown) {
      lastError = error;
      if (!inactiveUnitError(error)) throw error;
      const { stdout } = await runCommand("/usr/bin/systemctl", [
        "show", name, "--property=Result", "--property=ExecMainStatus",
      ]);
      const status = /^ExecMainStatus=([1-9][0-9]{0,2})$/m.exec(stdout)?.[1];
      if (status) {
        const workerFailureName = scopeRuntimeWorkerFailureForExitCode(Number(status));
        const activationError = new Error("Scope runtime activation failed");
        activationError.name = workerFailureName ?? `ScopeRuntimeActivationStatus${status}Error`;
        throw activationError;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Scope runtime did not activate");
}

async function readinessPublished(path: string, runtimeHandle: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > 128) throw new Error("Invalid scope runtime readiness marker");
    const buffer = Buffer.alloc(128);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8") === `${runtimeHandle}\n`;
  } finally {
    await handle.close();
  }
}

async function waitUntilReady(
  runCommand: ScopeRuntimeCommandRunner,
  name: string,
  readinessPath: string,
  runtimeHandle: string,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await waitUntilActive(runCommand, name);
    if (await readinessPublished(readinessPath, runtimeHandle)) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Scope runtime worker readiness unavailable");
}

async function cleanupSubmittedUnit(
  runCommand: ScopeRuntimeCommandRunner,
  name: string,
): Promise<boolean> {
  let cleaned = true;
  for (const action of ["stop", "reset-failed"] as const) {
    try {
      await runCommand("/usr/bin/systemctl", [action, name]);
    } catch (error: unknown) {
      if (!inactiveUnitError(error)) {
        cleaned = false;
        console.warn("[scope-runtime] submitted-unit cleanup failed:",
          error instanceof Error ? error.name : "UnknownError");
      }
    }
  }
  return cleaned;
}

async function cleanupOrphanedRuntimeRoots(
  stateRoot: string,
  retainedSuffixes: ReadonlySet<string>,
  canRemove?: (runtimeRoot: string, runtimeHandle: string) => Promise<boolean>,
): Promise<void> {
  const runtimesRoot = join(stateRoot, "runtimes");
  let directory;
  try {
    directory = await opendir(runtimesRoot);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let count = 0;
  for await (const entry of directory) {
    count += 1;
    if (count > MAX_RECONCILED_ENTRIES) throw new Error("Scope runtime reconciliation exceeds capacity");
    if (!/^[a-f0-9]{32}$/.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error("Unsafe reconciled scope runtime root");
    }
    if (!retainedSuffixes.has(entry.name)) {
      const runtimeRoot = join(runtimesRoot, entry.name);
      if (!canRemove || await canRemove(runtimeRoot, `runtime_${entry.name}`)) {
        await rm(runtimeRoot, { recursive: true, force: true });
      }
    }
  }
}

export function createSystemdScopeRuntimeLauncher(
  input: LauncherPaths & { runCommand?: ScopeRuntimeCommandRunner; stopInspection?: SystemdStopInspection },
): ScopeRuntimeLauncher {
  const paths: ResolvedLauncherPaths = {
    stateRoot: assertTrustedAbsolutePath(input.stateRoot),
    sdkDirectory: assertTrustedAbsolutePath(input.sdkDirectory),
    nativeDirectory: assertTrustedAbsolutePath(input.nativeDirectory),
    workerFile: assertTrustedAbsolutePath(input.workerFile),
    brokerSocket: assertTrustedAbsolutePath(input.brokerSocket),
    nodeBinary: assertTrustedAbsolutePath(input.nodeBinary ?? "/opt/matrix/runtime/node/bin/node"),
    codexBinary: assertTrustedAbsolutePath(input.codexBinary ?? SCOPE_RUNTIME_CODEX_EXECUTABLE),
    sandboxRoots: (input.sandboxRoots ?? []).map((root) => assertTrustedAbsolutePath(root)),
    botSandboxRoots: (input.botSandboxRoots ?? []).map((root) => assertTrustedAbsolutePath(root)),
    managedPiSandboxRoots: (input.managedPiSandboxRoots ?? []).map((root) => assertTrustedAbsolutePath(root)),
    ...(input.managedPiProjectHome ? { managedPiProjectHome: assertTrustedAbsolutePath(input.managedPiProjectHome) } : {}),
    ...(input.botRuntimeDirectory ? { botRuntimeDirectory: assertTrustedAbsolutePath(input.botRuntimeDirectory) } : {}),
  };
  const runCommand = input.runCommand ?? defaultRunCommand;

  function commandSocketPath(runtimeHandle: string): string {
    const handle = RuntimeHandleSchema.parse(runtimeHandle);
    return join(paths.stateRoot, "runtimes", handle.slice("runtime_".length), "command", WORKER_SOCKET_FILE);
  }

  const bindings = createBoundRunStore(paths.stateRoot);
  const submission = createSubmissionEvidence(bindings);
  // A bounded supervisor handles one receipt write per runtime; release on every outcome.
  const boundStops = new Set<string>();

  async function hasLaunchEvidence(runtimeRoot: string, runtimeHandle: string): Promise<boolean> {
    return await hasSubmissionWitness(runtimeRoot, runtimeHandle)
      || await readinessPublished(join(runtimeRoot, "ready"), runtimeHandle);
  }

  async function stopBound(
    binding: ScopeRuntimeLaunchBinding,
    known: ScopeRuntimeIdentity | undefined,
    currentGeneration: string,
    observeRejectedSubmission = false,
  ): Promise<ScopeRuntimeIdentity> {
    const saved = await bindings.read(binding);
    const { runtimeHandle, executionGeneration } = saved.identity;
    const interrupted = saved.state === "launching";
    const generation = BigInt(executionGeneration);
    const current = BigInt(currentGeneration);
    if (generation > current || (known && !sameRuntimeIdentity(saved.identity, known))) {
      throw new Error("Scope runtime Stop identity unavailable");
    }
    if (boundStops.has(runtimeHandle)) throw new Error("Scope runtime Stop already pending");
    if (saved.state === "stopped") {
      await bindings.advance(binding, saved.identity, "stopped");
      return saved.identity;
    }
    if (boundStops.size >= 32) throw new Error("Scope runtime Stop capacity unavailable");
    boundStops.add(runtimeHandle);
    const runtimesRoot = join(paths.stateRoot, "runtimes");
    const runtimeRoot = join(runtimesRoot, runtimeHandle.slice("runtime_".length));
    const bindingKey = boundRunKey(binding);
    try {
      const provenance = interrupted ? await readRuntimeProvenance(runtimeRoot, runtimeHandle) : undefined;
      const persistedWitness = provenance?.bindingKey === bindingKey
        && sameRuntimeIdentity(provenance, saved.identity)
        && (provenance.profileId ?? SCOPE_RUNTIME_PROFILE_ID) === saved.profileId
        && await hasLaunchEvidence(runtimeRoot, runtimeHandle);
      const needsManagerWitness = interrupted && !persistedWitness;
      if (needsManagerWitness && generation === current && !observeRejectedSubmission) {
        throw new Error("Scope runtime launch is unconfirmed");
      }
      if (!needsManagerWitness) await submission.persist(runtimeRoot, binding, saved.identity);
      await stopSystemdRuntime({
        runtimeHandle, expectedGeneration: executionGeneration, runCommand, inspection: input.stopInspection,
        ...(needsManagerWitness ? {
          recordObservedSubmission: () => submission.persist(runtimeRoot, binding, saved.identity),
        } : {}),
        async readProvenance() {
          const current = await bindings.read(binding);
          if ((current.state !== "launched" && !(interrupted && current.state === "launching"))
            || !sameRuntimeIdentity(current.identity, saved.identity) || current.profileId !== saved.profileId) {
            return undefined;
          }
          try {
            await assertPrivateDirectory(runtimesRoot);
            await assertPrivateDirectory(runtimeRoot);
          } catch (error: unknown) {
            if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
              // Restart reconciliation or an earlier cleanup can remove the disposable root.
              return { ...current.identity, profileId: current.profileId };
            }
            throw error;
          }
          const runtime = await readRuntimeProvenance(runtimeRoot, runtimeHandle);
          if (runtime && sameRuntimeIdentity(runtime, current.identity)
            && (runtime.bindingKey === bindingKey || (!runtime.bindingKey && !interrupted))
            && (runtime.profileId ?? SCOPE_RUNTIME_PROFILE_ID) === current.profileId) {
            return { ...current.identity, profileId: current.profileId };
          }
          return undefined;
        },
      });
      await rm(runtimeRoot, { recursive: true, force: true });
      await bindings.advance(binding, saved.identity, "stopped");
      return saved.identity;
    } finally {
      boundStops.delete(runtimeHandle);
    }
  }

  return {
    async supportedAdapters(profileId?: string) {
      if (piProfileIdentity(profileId)) {
        const roots = profileId === SCOPE_RUNTIME_BOT_PROFILE_ID ? paths.botSandboxRoots : paths.managedPiSandboxRoots;
        if (!paths.botRuntimeDirectory || roots.length === 0) return [];
        try {
          await validateBotRuntimeSources(paths);
          return [{
            adapterId: SCOPE_RUNTIME_BOT_ADAPTER_ID,
            harnessVersion: SCOPE_RUNTIME_BOT_HARNESS_VERSION,
            workloads: ["bot_agent" as const],
          }];
        } catch (error: unknown) {
          console.warn("[scope-runtime] bot profile disabled:", error instanceof Error ? error.name : "UnknownError");
          return [];
        }
      }
      if (profileId !== undefined && profileId !== SCOPE_RUNTIME_PROFILE_ID) return [];
      await validateRuntimeSources(paths);
      const adapters = [{
        adapterId: "claude-code",
        harnessVersion: SCOPE_RUNTIME_HARNESS_VERSION,
        workloads: ["chat_ai" as const],
      }];
      try {
        await verifyCodexBinary(paths.codexBinary, runCommand);
        adapters.push({
          adapterId: "codex",
          harnessVersion: SCOPE_RUNTIME_CODEX_VERSION,
          workloads: ["chat_ai" as const],
        });
      } catch (error: unknown) {
        console.warn("[scope-runtime] Codex adapter disabled:",
          error instanceof Error ? error.name : "UnknownError");
      }
      return adapters;
    },
    async active(): Promise<ReadonlySet<string>> {
      const { stdout } = await runCommand("/usr/bin/systemctl", [
        "list-units",
        "--type=service",
        "--state=active",
        "--plain",
        "--no-legend",
        `${UNIT_PREFIX}*.service`,
      ]);
      const running = new Set<string>();
      for (const line of stdout.split("\n")) {
        const name = line.trim().split(/\s+/, 1)[0];
        const match = name ? /^matrix-scope-runtime-([a-f0-9]{32})\.service$/.exec(name) : null;
        if (!match) continue;
        running.add(`runtime_${match[1]}`);
        if (running.size > MAX_RECONCILED_ENTRIES) throw new Error("Scope runtime liveness exceeds capacity");
      }
      return running;
    },
    async list(currentGeneration): Promise<ScopeRuntimeReconciledRuntime[]> {
      const { stdout } = await runCommand("/usr/bin/systemctl", [
        "list-units",
        "--type=service",
        "--all",
        "--plain",
        "--no-legend",
        `${UNIT_PREFIX}*.service`,
      ]);
      const handles: ScopeRuntimeReconciledRuntime[] = [];
      const retainedSuffixes = new Set<string>();
      let entries = 0;
      for (const line of stdout.split("\n")) {
        const [name, loadState, activeState] = line.trim().split(/\s+/, 4);
        if (!name) continue;
        entries += 1;
        if (entries > MAX_RECONCILED_ENTRIES) throw new Error("Scope runtime reconciliation exceeds capacity");
        const match = /^matrix-scope-runtime-([a-f0-9]{32})\.service$/.exec(name);
        if (!match) throw new Error("Invalid reconciled scope runtime unit");
        const suffix = match[1]!;
        const runtimeHandle = RuntimeHandleSchema.parse(`runtime_${suffix}`);
        const runtimeRoot = join(paths.stateRoot, "runtimes", suffix);
        const readinessFile = join(runtimeRoot, "ready");
        const ready = activeState === "active" && await readinessPublished(readinessFile, runtimeHandle);
        // Preserve the manager's positive observation before ordinary startup
        // cleanup can remove a deactivating unit and its disposable provenance.
        const observed = currentGeneration !== undefined
          && (loadState === "loaded" || ready || await hasLaunchEvidence(runtimeRoot, runtimeHandle));
        const provenance = ready || observed ? await readRuntimeProvenance(runtimeRoot, runtimeHandle) : undefined;
        if (provenance && currentGeneration && observed
          && !await submission.rememberObserved(runtimeRoot, provenance, currentGeneration)) {
          retainedSuffixes.add(suffix);
          continue;
        }
        if (!ready || !provenance) {
          if (!await cleanupSubmittedUnit(runCommand, name)) {
            throw new Error("Scope runtime reconciliation cleanup unavailable");
          }
          await rm(runtimeRoot, { recursive: true, force: true });
          continue;
        }
        retainedSuffixes.add(suffix);
        handles.push({
          runtimeHandle: provenance.runtimeHandle,
          executionGeneration: provenance.executionGeneration,
          ...(provenance.profileId ? { profileId: provenance.profileId } : {}),
        });
        if (handles.length > 32) throw new Error("Scope runtime reconciliation exceeds capacity");
      }
      await cleanupOrphanedRuntimeRoots(paths.stateRoot, retainedSuffixes, currentGeneration === undefined
        ? undefined
        : async (runtimeRoot, runtimeHandle) => {
          // A worker can finish and disappear from systemd before the restart.
          // Its exact, private readiness marker still witnesses submission.
          const provenance = await readRuntimeProvenance(runtimeRoot, runtimeHandle);
          if (provenance?.bindingKey && await hasLaunchEvidence(runtimeRoot, runtimeHandle)) {
            return submission.rememberObserved(runtimeRoot, provenance, currentGeneration);
          }
          return true;
        });
      return handles;
    },
    async start(request: ScopeRuntimeLaunchRequest): Promise<void> {
      // Capability discovery runs before the gateway opens this socket. Only
      // an actual workload launch requires the broker to be listening.
      await validateBrokerSocket(paths.brokerSocket);
      const binding = request.binding;
      const identity = { runtimeHandle: request.runtimeHandle, executionGeneration: request.executionGeneration };
      if (binding) await bindings.reserve(binding, identity, request.profileId ?? SCOPE_RUNTIME_PROFILE_ID);
      const { root, readinessFile, commandDirectory } = await prepareRuntimeRoot(paths.stateRoot, request);
      let submitted = false;
      let witnessPending = false;
      try {
        const bot = isPiLaunch(request);
        const chatSources = bot ? undefined : await validateRuntimeSources(paths, request.adapterId, runCommand);
        const botSources = bot ? await validateBotRuntimeSources(paths) : undefined;
        const mounts = request.sandbox
          ? request.profileId === SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID
            ? await resolveManagedPiMountSources(request.sandbox, paths, runCommand)
            : await validateSandboxMountSources(request.sandbox, {
                allowedRoots: bot ? paths.botSandboxRoots : paths.sandboxRoots,
              })
          : undefined;
        const sandboxProperties = request.sandbox && mounts
          ? buildSandboxSystemdProperties(request.sandbox, mounts)
          : undefined;
        const common = { scopeRoot: root, brokerSocket: paths.brokerSocket, readinessFile, commandDirectory, nodeBinary: paths.nodeBinary };
        const args = botSources
          ? buildBotSystemdRunArgs(request, { ...common, botRuntimeDirectory: botSources.botRuntimeDirectory }, {
              sandboxProperties: sandboxProperties ?? [], workspaceIdentity: mounts?.workspaceIdentity,
            })
          : buildFixedSystemdRunArgs(request, { ...common, ...chatSources! }, sandboxProperties ? { sandboxProperties } : {});
        submitted = true;
        await runCommand("/usr/bin/systemd-run", args);
        if (binding) {
          witnessPending = true;
          await submission.persist(dirname(root), binding, identity);
          witnessPending = false;
        }
        await waitUntilReady(
          runCommand,
          unitName(request.runtimeHandle),
          readinessFile,
          request.runtimeHandle,
        );
      } catch (error: unknown) {
        if (witnessPending) throw error;
        if (binding && submitted) {
          // A rejected command can have reached systemd. The same proof as
          // explicit Stop must preserve or settle its identity before cleanup.
          try {
            await stopBound(binding, identity, request.executionGeneration, true);
          } catch (stopError: unknown) {
            console.warn("[scope-runtime] rejected bound submission remains unconfirmed:",
              stopError instanceof Error ? stopError.name : "UnknownError");
          }
          throw error;
        }
        const cleaned = !submitted
          || await cleanupSubmittedUnit(runCommand, unitName(request.runtimeHandle));
        if (cleaned) await rm(dirname(root), { recursive: true, force: true });
        throw error;
      }
    },
    async runChat(input): Promise<{ text: string }> {
      if (!EXECUTION_GENERATION.test(input.executionGeneration)) {
        throw new Error("Invalid scope runtime generation");
      }
      return runWorkerChat(commandSocketPath(input.runtimeHandle), input);
    },
    async runBot(input): Promise<ScopeRuntimeBotWorkerReply> {
      if (!EXECUTION_GENERATION.test(input.executionGeneration)) {
        throw new Error("Invalid scope runtime generation");
      }
      return runWorkerBotCommand(commandSocketPath(input.runtimeHandle), input);
    },
    stopBound,
    async stop(runtimeHandle: string, expectedGeneration?: string): Promise<void> {
      const handle = RuntimeHandleSchema.parse(runtimeHandle);
      const runtimeRoot = join(paths.stateRoot, "runtimes", handle.slice("runtime_".length));
      await stopSystemdRuntime({
        runtimeHandle: handle, expectedGeneration, runCommand, inspection: input.stopInspection,
        async readProvenance() {
          await assertPrivateDirectory(paths.stateRoot);
          await assertPrivateDirectory(join(paths.stateRoot, "runtimes"));
          await assertPrivateDirectory(runtimeRoot);
          return readRuntimeProvenance(runtimeRoot, handle);
        },
      });
      await rm(runtimeRoot, { recursive: true, force: true });
    },
  };
}

export async function nextExecutionGeneration(path: string): Promise<string> {
  const target = assertTrustedAbsolutePath(path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  let current = 0n;
  try {
    const raw = (await readFile(target, "utf8")).trim();
    if (!/^(0|[1-9][0-9]{0,19})$/.test(raw)) throw new Error("Invalid execution generation");
    current = BigInt(raw);
  } catch (error: unknown) {
    if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const next = current + 1n;
  if (next > 9_999_999_999_999_999_999n) throw new Error("Execution generation exhausted");
  const temporary = `${target}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${next}\n`, { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } catch (error: unknown) {
    try {
      await rm(temporary, { force: true });
    } catch (cleanupError: unknown) {
      console.warn("[scope-runtime] generation temp cleanup failed:",
        cleanupError instanceof Error ? cleanupError.name : "UnknownError");
    }
    throw error;
  }
  return String(next);
}
