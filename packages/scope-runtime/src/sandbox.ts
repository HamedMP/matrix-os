/**
 * S07 / T036: sandbox policy for shared runs and shared terminals.
 *
 * The fixed profile (profile.ts) is pinned by its digest and never changes
 * here. The sandbox policy is an additive layer applied on top of it for
 * runs that act for a collaborator: an actor/scope/worktree mount manifest
 * decides what the run can see, the network is denied, credential locations
 * are made inaccessible, and resource caps may only narrow the fixed limits.
 * Nothing in this module reads prompt text or run output.
 */
import { createHash } from "node:crypto";
import { constants, lstat, open, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod/v4";
import { RegisteredFolderProjectSchema, SCOPE_RUNTIME_PROFILE_LIMITS, type ScopeRuntimeSandboxManifest, type ScopeRuntimeWorkload } from "./protocol.js";

export const SCOPE_RUNTIME_SANDBOX_POLICY_VERSION = 2;
export const SANDBOX_WORKSPACE_MOUNT = "/workspace/project";
const WORKTREE_TOKEN = "<worktree>";

/** Environment keys that must never reach a sandboxed process. */
export const FORBIDDEN_SANDBOX_ENVIRONMENT = Object.freeze([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GIT_ASKPASS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_SSH_COMMAND",
  "SSH_AUTH_SOCK",
  "SSH_ASKPASS",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "MATRIX_FORGE_TOKEN",
  "MATRIX_UPGRADE_TOKEN",
  "UPGRADE_TOKEN",
  "DATABASE_URL",
  "PIPEDREAM_CLIENT_SECRET",
] as const);

/** Host locations that hold owner credentials; hidden even if a bind mount reaches near them. */
const INACCESSIBLE_PATHS = Object.freeze([
  "-/opt/matrix/env",
  "-/etc/matrix",
  "-/home/matrix/.gitconfig",
  "-/home/matrix/.git-credentials",
  "-/home/matrix/.config/gh",
  "-/home/matrix/.ssh",
  "-/home/matrix/.claude",
  "-/home/matrix/.codex",
  "-/home/matrix/home/.hermes",
  "-/root",
] as const);

const SANDBOX_PROPERTY_TEMPLATE = Object.freeze([
  `BindPaths=${WORKTREE_TOKEN}:${SANDBOX_WORKSPACE_MOUNT}`,
  "PrivateNetwork=yes",
  "IPAddressDeny=any",
  "RestrictAddressFamilies=AF_UNIX",
  "ProtectHome=yes",
  "ProtectSystem=strict",
  "NoNewPrivileges=yes",
  "RestrictSUIDSGID=yes",
  "LockPersonality=yes",
  "MemoryDenyWriteExecute=no",
  ...INACCESSIBLE_PATHS.map((path) => `InaccessiblePaths=${path}`),
  `UnsetEnvironment=${FORBIDDEN_SANDBOX_ENVIRONMENT.join(" ")}`,
] as const);

// This is the workload's own isolated namespace, never host networking.
// Only the SDK -> local HTTP bridge hop uses IP; the bridge reaches the
// credential broker over its authenticated Unix socket. All external IPs
// remain denied and there is no interface/route to the host or Internet.
const BROKER_LOOPBACK_PROPERTIES = Object.freeze([
  "IPAddressAllow=localhost",
  "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
] as const);

export const SCOPE_RUNTIME_SANDBOX_POLICY_DIGEST = createHash("sha256")
  .update(`${[
    `SandboxPolicyVersion=${SCOPE_RUNTIME_SANDBOX_POLICY_VERSION}`,
    ...SANDBOX_PROPERTY_TEMPLATE,
    `BrokerOnly=${BROKER_LOOPBACK_PROPERTIES.join(",")}`,
    `ForbiddenEnvironment=${FORBIDDEN_SANDBOX_ENVIRONMENT.join(",")}`,
  ].join("\n")}\n`)
  .digest("hex");

export const SCOPE_RUNTIME_SANDBOX_CAPABILITY = Object.freeze({
  policyVersion: SCOPE_RUNTIME_SANDBOX_POLICY_VERSION,
  policyDigest: SCOPE_RUNTIME_SANDBOX_POLICY_DIGEST,
  // The fixed launcher has Chat and bot workers only; no PTY adapter is installed.
  workloads: ["chat_ai", "bot_agent"] as ScopeRuntimeWorkload[],
});

/** Host-managed project and worktree directories eligible for shared execution. */
export function sandboxRootsForHome(homePath: string): string[] {
  const home = assertTrustedHostPath(homePath);
  return [join(home, "projects"), join(home, "worktrees")];
}

/** Bot workspaces (`~/bots/<botId>`); the only roots a `bot_agent` workload may bind. */
export function botSandboxRootsForHome(homePath: string): string[] {
  const home = assertTrustedHostPath(homePath);
  return [join(home, "bots")];
}

/** Server-owned Chat workspaces and separately owner-authorized project/worktree roots. */
export function managedPiSandboxRootsForHome(homePath: string): string[] {
  const home = assertTrustedHostPath(homePath);
  return [join(home, "agent-workspaces"), ...sandboxRootsForHome(home)];
}

export interface SandboxMountSources {
  /** Canonical (realpath) host directory that is bound at `SANDBOX_WORKSPACE_MOUNT`. */
  worktreeHostPath: string;
  workspaceIdentity?: string;
}

function assertTrustedHostPath(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || value.includes("\n") || value.includes("\r")
    || value.includes(":") || value.split(sep).includes("..")) {
    throw new Error("Invalid sandbox worktree path");
  }
  return value;
}

/** Encode one source token for systemd-run's BindPaths property parser. */
export function encodeSandboxBindSource(path: string): string {
  const validated = assertTrustedHostPath(path);
  return /[\s"'\\]/.test(validated) ? `"${validated.replace(/["\\]/g, "\\$&")}"` : validated;
}

/**
 * Materialises the sandbox systemd properties for a validated manifest.
 * Pure: the caller supplies the already validated mount sources. Limits
 * only ever narrow the fixed profile (the schema rejects wider values).
 */
export function buildSandboxSystemdProperties(
  manifest: ScopeRuntimeSandboxManifest,
  sources: SandboxMountSources,
): string[] {
  const worktree = encodeSandboxBindSource(sources.worktreeHostPath);
  const properties = SANDBOX_PROPERTY_TEMPLATE.map((property) => property.replace(WORKTREE_TOKEN, () => worktree));
  if (manifest.network === "broker_only") properties.push(...BROKER_LOOPBACK_PROPERTIES);
  if (manifest.worktree.mode === "ro") {
    properties[0] = `BindReadOnlyPaths=${worktree}:${SANDBOX_WORKSPACE_MOUNT}`;
  }
  if (sources.workspaceIdentity) properties[0] += ":norbind";
  if (manifest.limits) {
    properties.push(
      `MemoryMax=${manifest.limits.memoryMaxBytes}`,
      `CPUQuota=${manifest.limits.cpuQuotaPercent}%`,
      `TasksMax=${manifest.limits.tasksMax}`,
    );
  }
  return properties;
}

/** Rejects an environment list that would leak a credential or Git configuration into the sandbox. */
export function assertSandboxEnvironment(environment: readonly string[]): void {
  for (const entry of environment) {
    const key = entry.split("=", 1)[0] ?? "";
    if ((FORBIDDEN_SANDBOX_ENVIRONMENT as readonly string[]).includes(key)) {
      throw new Error("Sandbox environment carries a forbidden variable");
    }
  }
}

async function assertNoSymlinkComponents(path: string): Promise<void> {
  let current = path;
  while (current !== dirname(current)) {
    const entry = await lstat(current);
    if (entry.isSymbolicLink()) throw new Error("Sandbox worktree path traverses a symbolic link");
    current = dirname(current);
  }
}

async function assertNotSwappable(worktree: string, allowedRoot: string): Promise<void> {
  let current = dirname(worktree);
  while (current.startsWith(allowedRoot) && current !== dirname(current)) {
    const entry = await lstat(current);
    if ((entry.mode & 0o002) !== 0 && (entry.mode & 0o1000) === 0) {
      throw new Error("Sandbox worktree parent is world-writable");
    }
    if (current === allowedRoot) break;
    current = dirname(current);
  }
}

async function assertNoHardlinkedEntries(worktree: string): Promise<void> {
  // Bounded: only the worktree's own top-level entries are checked. A bind
  // mount cannot follow a hardlink out of the tree, but a hardlinked file
  // shares its inode with a file elsewhere on the host, so the tree must not
  // contain one at the boundary the collaborator can reach first.
  const entries = await readdir(worktree, { withFileTypes: true });
  if (entries.length > 4_096) throw new Error("Sandbox worktree root has too many entries to verify");
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const stats = await lstat(resolve(worktree, entry.name));
    if (stats.nlink > 1) throw new Error("Sandbox worktree contains a hardlinked file");
  }
}

const MAX_PROJECT_RECORD_BYTES = 256 * 1024;
const ActiveFolderProjectSchema = RegisteredFolderProjectSchema.extend({
  kind: z.literal("folder").optional(),
  remote: z.string().optional(),
  github: z.unknown().optional(),
  localPath: z.string().min(1).max(4_096),
  ownerScope: z.object({ type: z.literal("user"), id: z.string().min(1).max(128) }),
  archivedAt: z.undefined().optional(),
  deletingAt: z.undefined().optional(),
}).strip();

async function registeredFolderHome(
  manifest: ScopeRuntimeSandboxManifest,
  requested: string,
  homePath: string,
): Promise<string | undefined> {
  const identity = RegisteredFolderProjectSchema.parse(manifest.registeredProject);
  const home = assertTrustedHostPath(homePath);
  await assertNoSymlinkComponents(home);
  const rel = relative(home, requested);
  const first = rel.split(sep)[0]!;
  // Keep OS state, private bot workspaces, and service-owned data out of folder grants.
  if (!rel || isAbsolute(rel) || first === ".." || first.startsWith(".")
    || ["agents", "bots", "data", "system"].includes(first) || rel === "projects" || rel === "worktrees") {
    return undefined;
  }
  const recordPath = join(home, "system", "projects", identity.slug, "config.json");
  await assertNoSymlinkComponents(recordPath);
  await assertNotSwappable(recordPath, home);
  const file = await open(recordPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_PROJECT_RECORD_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const current = await lstat(recordPath);
    if (bytesRead !== stat.size || current.dev !== stat.dev || current.ino !== stat.ino
      || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) return undefined;
    const parsed = ActiveFolderProjectSchema.safeParse(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")));
    if (!parsed.success) return undefined;
    const project = parsed.data;
    // A legacy record outside the fixed Project roots is a folder unless it points to a Git remote.
    const isFolder = project.kind === "folder" || (!project.kind && !project.remote && !project.github);
    if (isFolder && project.id === identity.id && project.slug === identity.slug
      && project.ownerScope.id === manifest.actorId && project.localPath === requested) return home;
    return undefined;
  } finally {
    await file.close();
  }
}

/**
 * Validates the manifest's mount sources against the host before launch:
 * absolute, under an allowed root, a real directory reached without symbolic
 * links, not swappable through a world-writable parent, and without hardlinked
 * top-level files. Returns the canonical path to bind.
 */
export async function validateSandboxMountSources(
  manifest: ScopeRuntimeSandboxManifest,
  options: { allowedRoots: readonly string[]; managedPiProjectHome?: string },
): Promise<SandboxMountSources> {
  const requested = assertTrustedHostPath(manifest.worktree.hostPath);
  const roots = options.allowedRoots.map((root) => assertTrustedHostPath(root));
  if (roots.length === 0) throw new Error("Sandbox worktree roots are not configured");
  const canonicalRoots = (await Promise.all(roots.map(async (root) => {
    try {
      // Owner-writable parent roots must not widen the fixed allowlist through a symlink.
      await assertNoSymlinkComponents(root);
      return await realpath(root);
    } catch (error: unknown) {
      if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }))).filter((root): root is string => root !== undefined);
  const allowedRoot = canonicalRoots.find((root) => requested === root || requested.startsWith(`${root}${sep}`))
    ?? (options.managedPiProjectHome && manifest.registeredProject
      ? await registeredFolderHome(manifest, requested, options.managedPiProjectHome) : undefined);
  if (!allowedRoot) throw new Error("Sandbox worktree is outside the allowed roots");
  await assertNoSymlinkComponents(requested);
  const canonical = await realpath(requested);
  if (canonical !== requested) throw new Error("Sandbox worktree path is not canonical");
  const entry = await lstat(canonical, { bigint: true });
  if (!entry.isDirectory()) throw new Error("Sandbox worktree is not a directory");
  await assertNotSwappable(canonical, allowedRoot);
  await assertNoHardlinkedEntries(canonical);
  return {
    worktreeHostPath: canonical,
    ...(options.managedPiProjectHome ? { workspaceIdentity: `${entry.dev}:${entry.ino}` } : {}),
  };
}

export { SCOPE_RUNTIME_PROFILE_LIMITS };
