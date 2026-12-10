import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, opendir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, parse } from "node:path";
import { promisify } from "node:util";
import { ProviderLocalAcpAgentsSchema, type ProviderDiscoveredHarnessId, type ProviderHarnessBinary,
  type ProviderHarnessDiscoveryEntry, type ProviderLocalAcpAgent } from "@matrix-os/contracts";

const VERSION_PROBE_TIMEOUT_MS = 1_000;
const VERSION_PROBE_MAX_OUTPUT = 4_096;
const VERSION_PROBE_CONCURRENCY = 3;
const MATRIX_NODE_PREFIX = "/opt/matrix/runtime/node";
const SYSTEM_BIN_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
const VERSION = /\bv?(\d{1,8}\.\d{1,8}(?:\.\d{1,8}){0,2}(?:[-+][\w.-]{1,24})?)(?=\s|$|[),])/;
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/;
const run = promisify(execFile);

type BinarySource = Extract<ProviderHarnessBinary, { state: "found" }>["source"];
type Directory = { path: string; source: BinarySource; label: string };
type Harness = { id: ProviderDiscoveredHarnessId; displayName: string; commands: readonly string[] };

const BUILTIN_HARNESSES: readonly Harness[] = [
  { id: "claude", displayName: "Claude Code", commands: ["claude"] },
  { id: "codex", displayName: "Codex", commands: ["codex"] },
  { id: "opencode", displayName: "OpenCode", commands: ["opencode"] },
  { id: "pi", displayName: "Pi", commands: ["pi"] },
  { id: "cursor", displayName: "Cursor", commands: ["cursor-agent"] },
  { id: "antigravity", displayName: "Antigravity", commands: ["agy", "antigravity"] },
  { id: "kiro", displayName: "Kiro", commands: ["kiro-cli"] },
  { id: "fx", displayName: "Fx", commands: ["fx"] },
  { id: "muse", displayName: "Muse", commands: ["muse"] },
  { id: "hermes", displayName: "Hermes", commands: ["hermes"] },
  { id: "openclaw", displayName: "OpenClaw", commands: ["openclaw"] },
];

export interface HarnessBinaryDiscoveryInput {
  home: string;
  path?: string;
  nodePrefix?: string;
  systemDirectories?: readonly string[];
  overrides?: Partial<Record<ProviderDiscoveredHarnessId, string>>;
  acpAgents?: readonly ProviderLocalAcpAgent[];
}

function safeAbsolutePath(path: string): boolean {
  return path.length <= 4096 && isAbsolute(path) && !CONTROL_CHARACTERS.test(path);
}

function isUnavailablePath(error: unknown): boolean {
  return error instanceof Error && ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"]
    .includes((error as NodeJS.ErrnoException).code ?? "");
}

async function trustedParents(executable: string, uid: number | undefined, systemUid: number): Promise<boolean> {
  if (uid === undefined) return true;
  let directory = dirname(executable);
  for (let depth = 0; depth < 128; depth++) {
    const metadata = await stat(directory);
    const trustedOwner = metadata.uid === systemUid || metadata.uid === uid;
    const rootStickyDirectory = metadata.uid === systemUid && (metadata.mode & 0o1000) !== 0;
    if (!metadata.isDirectory() || !trustedOwner || ((metadata.mode & 0o022) !== 0 && !rootStickyDirectory)) return false;
    const parent = dirname(directory);
    if (parent === directory) return true;
    directory = parent;
  }
  return false;
}

const UNSAFE_LOCATION = Symbol("unsafe harness executable location");

async function inspectHarnessExecutable(home: string, path: string): Promise<string | typeof UNSAFE_LOCATION | null> {
  if (CONTROL_CHARACTERS.test(path) || path.split("/").includes("..")) return null;
  const candidate = path.startsWith("~/") && safeAbsolutePath(home) ? join(home, path.slice(2)) : path;
  if (!safeAbsolutePath(candidate)) return null;
  try {
    const resolved = await realpath(candidate);
    if (!safeAbsolutePath(resolved)) return null;
    const metadata = await stat(resolved);
    const uid = process.getuid?.();
    const systemUid = uid === undefined ? 0 : (await stat(parse(resolved).root)).uid;
    if (!metadata.isFile()) return null;
    await access(resolved, constants.X_OK);
    if ((metadata.mode & 0o6022) !== 0 || (uid !== undefined && metadata.uid !== uid && metadata.uid !== systemUid)
      || !await trustedParents(resolved, uid, systemUid)) return UNSAFE_LOCATION;
    return resolved;
  } catch (error) {
    if (isUnavailablePath(error)) return null;
    throw error;
  }
}

/** Use the verified absolute file as the executable so the stored path cannot supply arguments. */
export async function validateHarnessExecutable(home: string, path: string): Promise<string | null> {
  const result = await inspectHarnessExecutable(home, path);
  return typeof result === "string" ? result : null;
}

function harnessRegistry(acpAgents: readonly ProviderLocalAcpAgent[] | undefined): Harness[] {
  const local = ProviderLocalAcpAgentsSchema.parse(acpAgents ?? []);
  return [...BUILTIN_HARNESSES, ...local.map((agent): Harness => ({
    id: `acp:${agent.id}`, displayName: agent.displayName, commands: [agent.executable],
  }))];
}

export function harnessDiscoveryPreview(input: Pick<HarnessBinaryDiscoveryInput, "acpAgents" | "overrides">): ProviderHarnessDiscoveryEntry[] {
  return harnessRegistry(input.acpAgents).map(({ id, displayName }) => ({
    id, displayName, overrideSet: Object.hasOwn(input.overrides ?? {}, id), binary: { state: "checking" },
  }));
}

async function versionManagerDirectories(root: string, suffix: string): Promise<string[]> {
  try {
    const versions: string[] = [];
    const directory = await opendir(root);
    let remaining = 64;
    for await (const entry of directory) {
      if (entry.isDirectory() && /^v?\d+(?:\.\d+){1,2}$/.test(entry.name)) versions.push(entry.name);
      if (--remaining === 0) break;
    }
    return versions.sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
      .slice(0, 8).map(version => join(root, version, suffix));
  } catch (error) {
    if (isUnavailablePath(error)) return [];
    throw error;
  }
}

async function discoveryDirectories(input: HarnessBinaryDiscoveryInput): Promise<Directory[]> {
  const { home, nodePrefix = MATRIX_NODE_PREFIX } = input;
  const [fnm, nvm, mise] = await Promise.all([
    versionManagerDirectories(join(home, ".local/share/fnm/node-versions"), "installation/bin"),
    versionManagerDirectories(join(home, ".nvm/versions/node"), "bin"),
    versionManagerDirectories(join(home, ".local/share/mise/installs/node"), "bin"),
  ]);
  const runtime = safeAbsolutePath(nodePrefix) ? [join(nodePrefix, "bin")] : [];
  if (input.nodePrefix === undefined) runtime.push(dirname(process.execPath));
  const common = [".local/bin", "bin", ".opencode/bin", ".antigravity/bin", ".volta/bin", ".asdf/shims", ".local/share/mise/shims"];
  const directories: Directory[] = [
    ...(input.path ?? "").slice(0, 32768).split(delimiter).slice(0, 64)
      .map(path => ({ path, source: "path" as const, label: "On PATH" })),
    ...runtime.map(path => ({ path, source: "runtime" as const, label: "Runtime bin" })),
    ...common.map(path => ({ path: join(home, path), source: "common" as const, label: `~/${path}` })),
    ...[...fnm, ...nvm, ...mise].map(path => ({ path, source: "common" as const, label: "Node version manager" })),
    ...(input.systemDirectories ?? SYSTEM_BIN_DIRECTORIES).slice(0, 8)
      .map(path => ({ path, source: "common" as const, label: "System bin" })),
  ];
  const seen = new Set<string>();
  return directories.filter(({ path }) => {
    if (!safeAbsolutePath(path) || seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}

async function versionOf(executable: string, home: string, path: string): Promise<string | null> {
  try {
    const result = await run(executable, ["--version"], {
      cwd: home, env: { HOME: home, PATH: path, LANG: "C", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1" },
      encoding: "utf8", timeout: VERSION_PROBE_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: VERSION_PROBE_MAX_OUTPUT,
      windowsHide: true,
    });
    return VERSION.exec(result.stdout)?.[1] ?? VERSION.exec(result.stderr)?.[1] ?? null;
  } catch (error) {
    // Existence and execution permission were checked separately. A CLI may not support --version.
    if (error instanceof Error && ("code" in error || "killed" in error)) return null;
    throw error;
  }
}

async function findBinary(harness: Harness, input: HarnessBinaryDiscoveryInput, directories: Directory[], path: string): Promise<ProviderHarnessBinary> {
  const found = async (executable: string, source: BinarySource, pathLabel: string): Promise<ProviderHarnessBinary> => ({
    state: "found", version: await versionOf(executable, input.home, path), source, pathLabel,
  });
  const override = Object.hasOwn(input.overrides ?? {}, harness.id) ? input.overrides?.[harness.id] : undefined;
  const blocked = { state: "blocked", reason: "unsafe_location" } as const;
  const missing = { state: "not_found_on_path" } as const;
  if (override !== undefined) {
    const executable = await inspectHarnessExecutable(input.home, override);
    if (executable === UNSAFE_LOCATION) return blocked;
    return executable ? found(executable, "override", "Custom path") : missing;
  }
  let blockedCandidate = false;
  for (const directory of directories) {
    for (const name of harness.commands) {
      const executable = await inspectHarnessExecutable(input.home, join(directory.path, name));
      if (typeof executable === "string") return found(executable, directory.source, directory.label);
      if (executable === UNSAFE_LOCATION) blockedCandidate = true;
    }
  }
  return blockedCandidate ? blocked : missing;
}

export async function discoverHarnessBinaries(input: HarnessBinaryDiscoveryInput): Promise<ProviderHarnessDiscoveryEntry[]> {
  const directories = await discoveryDirectories(input);
  const path = directories.map(({ path }) => path).join(delimiter);
  const harnesses = harnessRegistry(input.acpAgents);
  const rows: ProviderHarnessDiscoveryEntry[] = [];
  for (let offset = 0; offset < harnesses.length; offset += VERSION_PROBE_CONCURRENCY) {
    const batch = harnesses.slice(offset, offset + VERSION_PROBE_CONCURRENCY);
    rows.push(...await Promise.all(batch.map(async harness => ({
      id: harness.id, displayName: harness.displayName, overrideSet: Object.hasOwn(input.overrides ?? {}, harness.id),
      binary: await findBinary(harness, input, directories, path),
    }))));
  }
  return rows;
}
