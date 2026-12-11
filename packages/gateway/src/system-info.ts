import { COLLABORATION_DIRECT_PROTOCOL_VERSION, RUNNING_RUNTIME_COMPATIBILITY, type RuntimeCompatibility } from "@matrix-os/contracts";
import { describeGatewayCollaborationConfiguration } from "./collaboration/config.js";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  statfsSync,
} from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { loadSkills, resolveKernelConfigFile } from "@matrix-os/kernel";
import type { HostBundleRelease } from "./system-update.js";

const startTime = Date.now();
const startedAt = new Date(startTime).toISOString();
const SYSTEM_INFO_FILE_MAX_BYTES = 64 * 1024;
const SYSTEM_INFO_CACHE_TTL_MS = 5_000;
const SYSTEM_INFO_CACHE_MAX_ENTRIES = 8;
const PACKAGE_VERSION_PATH = join(import.meta.dirname, "..", "..", "..", "package.json");
const BOOTSTRAP_PHASE_MAX_SECONDS = 86_400;

export interface HostBootstrapAttestation {
  schemaVersion: 1;
  targetBundleVersion: string;
  imageSource: "clean_image" | "snapshot";
  fastPathSelected: boolean;
  fullBundleDownloaded: boolean;
  systemPrerequisitesReused: boolean;
  bundleArchivePresent: boolean;
  targetBundleSha256: string;
  timing: {
    systemPrerequisitesReadySeconds: number;
    hostBundleReadySeconds: number;
    coreServicesStartedSeconds: number;
  };
}

interface RuntimeHostBundleRelease extends HostBundleRelease {
  bootstrap?: HostBootstrapAttestation;
}

interface CachedSystemInfoFile<T> {
  expiresAt: number;
  value: T;
}

const systemInfoFileCache = new Map<string, CachedSystemInfoFile<unknown>>();

function readCachedSystemInfoFile<T>(cacheKey: string, read: () => T): T {
  const cached = systemInfoFileCache.get(cacheKey) as CachedSystemInfoFile<T> | undefined;
  if (cached && cached.expiresAt > Date.now()) {
    systemInfoFileCache.delete(cacheKey);
    systemInfoFileCache.set(cacheKey, cached);
    return cached.value;
  }

  const value = read();
  systemInfoFileCache.delete(cacheKey);
  systemInfoFileCache.set(cacheKey, {
    expiresAt: Date.now() + SYSTEM_INFO_CACHE_TTL_MS,
    value,
  });
  while (systemInfoFileCache.size > SYSTEM_INFO_CACHE_MAX_ENTRIES) {
    const oldestKey = systemInfoFileCache.keys().next().value;
    if (oldestKey === undefined) break;
    systemInfoFileCache.delete(oldestKey);
  }
  return value;
}

function readBoundedTextFile(file: string): string {
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > SYSTEM_INFO_FILE_MAX_BYTES) return "";
    const buffer = Buffer.alloc(stat.size);
    const bytesRead = readSync(fd, buffer, 0, stat.size, 0);
    return buffer.subarray(0, bytesRead).toString("utf-8");
  } finally {
    closeSync(fd);
  }
}

function logSystemInfoReadFailure(context: string, err: unknown): void {
  console.warn(
    `[system-info] ${context}:`,
    err instanceof Error ? err.message : String(err),
  );
}

function isMissingFileError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

function parseSafeSystemVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed) ? trimmed : undefined;
}

function parseReleaseChannel(value: unknown): string | undefined {
  return typeof value === "string" && ["stable", "canary", "beta", "dev"].includes(value)
    ? value
    : undefined;
}

function parseInstalledRelease(value: unknown): HostBundleRelease | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const parsed = value as HostBundleRelease;
  const version = parseSafeSystemVersion(parsed.version);
  if (!version) return undefined;
  const channel = parseReleaseChannel(parsed.channel);
  const {
    version: _rawVersion,
    channel: _rawChannel,
    bootstrap: _untrustedBootstrap,
    ...metadata
  } = parsed as HostBundleRelease & { bootstrap?: unknown };
  return {
    ...metadata,
    version,
    ...(channel ? { channel } : {}),
  };
}

export function getVersion(release?: HostBundleRelease): string {
  const releaseVersion = parseSafeSystemVersion(release?.version);
  if (releaseVersion) return releaseVersion;
  const bundleVersionFile = process.env.MATRIX_BUNDLE_VERSION_FILE ?? "/opt/matrix/app/BUNDLE_VERSION";
  try {
    const bundleVersion = readCachedSystemInfoFile(`bundle:${bundleVersionFile}`, () => (
      parseSafeSystemVersion(readBoundedTextFile(bundleVersionFile))
    ));
    if (bundleVersion) return bundleVersion;
  } catch (err) {
    if (!isMissingFileError(err)) {
      logSystemInfoReadFailure("Failed to read installed bundle version", err);
    }
  }
  try {
    const legacyVersion = parseSafeSystemVersion(readFileSync("/app/VERSION", "utf-8"));
    if (legacyVersion) return legacyVersion;
  } catch (err) {
    if (!isMissingFileError(err)) {
      logSystemInfoReadFailure("Failed to read /app/VERSION", err);
    }
  }
  try {
    const pkg = JSON.parse(
      readFileSync(PACKAGE_VERSION_PATH, "utf-8"),
    );
    return parseSafeSystemVersion(pkg.version) ?? "0.0.0";
  } catch (err) {
    logSystemInfoReadFailure("Failed to read package.json version", err);
  }
  return "0.0.0";
}

/** Resolve the running version once at gateway startup without synchronous reads. */
export async function resolveRunningVersion(release?: HostBundleRelease): Promise<string> {
  const releaseVersion = parseSafeSystemVersion(release?.version);
  if (releaseVersion) return releaseVersion;

  const bundleVersionFile = process.env.MATRIX_BUNDLE_VERSION_FILE ?? "/opt/matrix/app/BUNDLE_VERSION";
  try {
    const file = await open(bundleVersionFile, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (info.isFile() && info.size <= SYSTEM_INFO_FILE_MAX_BYTES) {
        const buffer = Buffer.alloc(info.size);
        const { bytesRead } = await file.read(buffer);
        const version = parseSafeSystemVersion(buffer.subarray(0, bytesRead).toString("utf8"));
        if (version) return version;
      }
    } finally { await file.close(); }
  } catch (error) {
    if (!isMissingFileError(error)) logSystemInfoReadFailure("Failed to read installed bundle version", error);
  }
  try {
    const legacy = parseSafeSystemVersion(await readFile("/app/VERSION", "utf8"));
    if (legacy) return legacy;
  } catch (error) {
    if (!isMissingFileError(error)) logSystemInfoReadFailure("Failed to read /app/VERSION", error);
  }
  try {
    const pkg = JSON.parse(await readFile(PACKAGE_VERSION_PATH, "utf8"));
    return parseSafeSystemVersion(pkg.version) ?? "0.0.0";
  } catch (error) {
    logSystemInfoReadFailure("Failed to read package.json version", error);
    return "0.0.0";
  }
}

export interface SystemInfo {
  runtimeCompatibility: RuntimeCompatibility;
  version: string;
  runningVersion: string;
  channel?: string;
  updateChannel: string;
  model: string;
  effort: string;
  image: string;
  runtime: {
    handle: string | null;
    machineId: string | null;
    runtimeSlot: string;
  };
  capabilities: {
    collaboration: boolean;
    collaborationDirectProtocolVersion: number;
  };
  build: {
    sha: string;
    ref: string;
    date: string;
  };
  uptime: number;
  modules: number;
  channels: Record<string, boolean>;
  skills: number;
  templateVersion: string;
  installedVersion: string;
  startedAt: string;
  resources: {
    cpuCount: number;
    loadAverage: [number, number, number];
    memoryTotalBytes: number;
    memoryFreeBytes: number;
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
    homeDiskTotalBytes: number | null;
    homeDiskFreeBytes: number | null;
  };
  release?: RuntimeHostBundleRelease;
}

function parseBootstrapPhaseSeconds(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0
    && Number(value) <= BOOTSTRAP_PHASE_MAX_SECONDS
    ? Number(value)
    : undefined;
}

function parseHostBootstrapAttestation(value: unknown): HostBootstrapAttestation | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const targetBundleVersion = parseSafeSystemVersion(candidate.targetBundleVersion);
  const timing = candidate.timing;
  if (!timing || typeof timing !== "object" || Array.isArray(timing)) return undefined;
  const timingCandidate = timing as Record<string, unknown>;
  const systemPrerequisitesReadySeconds = parseBootstrapPhaseSeconds(
    timingCandidate.systemPrerequisitesReadySeconds,
  );
  const hostBundleReadySeconds = parseBootstrapPhaseSeconds(timingCandidate.hostBundleReadySeconds);
  const coreServicesStartedSeconds = parseBootstrapPhaseSeconds(
    timingCandidate.coreServicesStartedSeconds,
  );
  if (candidate.schemaVersion !== 1
    || targetBundleVersion === undefined
    || (candidate.imageSource !== "clean_image" && candidate.imageSource !== "snapshot")
    || typeof candidate.fastPathSelected !== "boolean"
    || typeof candidate.fullBundleDownloaded !== "boolean"
    || typeof candidate.systemPrerequisitesReused !== "boolean"
    || typeof candidate.bundleArchivePresent !== "boolean"
    || typeof candidate.targetBundleSha256 !== "string"
    || !/^[a-f0-9]{64}$/.test(candidate.targetBundleSha256)
    || systemPrerequisitesReadySeconds === undefined
    || hostBundleReadySeconds === undefined
    || coreServicesStartedSeconds === undefined
    || hostBundleReadySeconds < systemPrerequisitesReadySeconds
    || coreServicesStartedSeconds < hostBundleReadySeconds) {
    return undefined;
  }
  if (candidate.fastPathSelected
    && (candidate.imageSource !== "snapshot"
      || candidate.fullBundleDownloaded
      || !candidate.systemPrerequisitesReused
      || candidate.bundleArchivePresent)) {
    return undefined;
  }
  if (!candidate.fastPathSelected
    && (!candidate.fullBundleDownloaded
      || candidate.systemPrerequisitesReused
      || !candidate.bundleArchivePresent)) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    targetBundleVersion,
    imageSource: candidate.imageSource,
    fastPathSelected: candidate.fastPathSelected,
    fullBundleDownloaded: candidate.fullBundleDownloaded,
    systemPrerequisitesReused: candidate.systemPrerequisitesReused,
    bundleArchivePresent: candidate.bundleArchivePresent,
    targetBundleSha256: candidate.targetBundleSha256,
    timing: {
      systemPrerequisitesReadySeconds,
      hostBundleReadySeconds,
      coreServicesStartedSeconds,
    },
  };
}

function readHostBootstrapAttestation(): HostBootstrapAttestation | undefined {
  const file = process.env.MATRIX_BOOTSTRAP_ATTESTATION_FILE
    ?? "/var/lib/matrix/bootstrap-attestation.json";
  try {
    return readCachedSystemInfoFile(`bootstrap:${file}`, () => {
      const raw = readBoundedTextFile(file);
      if (!raw) return undefined;
      return parseHostBootstrapAttestation(JSON.parse(raw));
    });
  } catch (err) {
    if (!isMissingFileError(err)) {
      logSystemInfoReadFailure("Failed to read host bootstrap attestation", err);
    }
    return undefined;
  }
}

export function readReleaseInfo(): HostBundleRelease | undefined {
  const candidates = [process.env.MATRIX_RELEASE_FILE ?? "/opt/matrix/release.json"];

  for (const file of candidates) {
    try {
      const release = readCachedSystemInfoFile<HostBundleRelease | undefined>(`release:${file}`, () => {
        try {
          const raw = readBoundedTextFile(file);
          if (!raw) return undefined;
          return parseInstalledRelease(JSON.parse(raw));
        } catch (err) {
          if (isMissingFileError(err)) return undefined;
          throw err;
        }
      });
      if (release) return release;
    } catch (err) {
      logSystemInfoReadFailure("Failed to read release metadata", err);
    }
  }
  return undefined;
}

function readPersistentUpdateChannel(): string | undefined {
  const hostEnvFile = process.env.MATRIX_HOST_ENV_FILE ?? "/opt/matrix/env/host.env";
  try {
    return readCachedSystemInfoFile(`host-env:${hostEnvFile}`, () => {
      const raw = readBoundedTextFile(hostEnvFile);
      for (const line of raw.split(/\r?\n/)) {
        const match = line.match(/^MATRIX_UPDATE_CHANNEL=(stable|canary|beta|dev)$/);
        if (match) return match[1];
      }
      return undefined;
    });
  } catch (err) {
    if (!isMissingFileError(err)) {
      logSystemInfoReadFailure("Failed to read persistent update channel", err);
    }
    return undefined;
  }
}

function readDiskUsage(path: string): { totalBytes: number; freeBytes: number } | null {
  try {
    const stats = statfsSync(path);
    return {
      totalBytes: Number(stats.blocks) * Number(stats.bsize),
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
    };
  } catch (err) {
    logSystemInfoReadFailure(`Failed to read disk usage for ${path}`, err);
    return null;
  }
}

export function getSystemInfo(
  homePath: string,
  kernelOverrides: { model?: string; runningVersion?: string; runningBuild?: Readonly<SystemInfo["build"]>; collaborationConfigured?: boolean } = {},
): SystemInfo {
  const kernel = resolveKernelConfigFile(homePath);
  let modules = 0;
  const modulesPath = join(homePath, "system", "modules.json");
  if (existsSync(modulesPath)) {
    try {
      const data = JSON.parse(readFileSync(modulesPath, "utf-8"));
      modules = Array.isArray(data) ? data.length : 0;
    } catch (err) {
      logSystemInfoReadFailure("Failed to read modules", err);
    }
  }

  const channels: Record<string, boolean> = {};
  const configPath = join(homePath, "system", "config.json");
  if (existsSync(configPath)) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      if (cfg.channels) {
        for (const [id, conf] of Object.entries(cfg.channels)) {
          channels[id] = (conf as { enabled?: boolean }).enabled ?? false;
        }
      }
    } catch (err) {
      logSystemInfoReadFailure("Failed to read channel config", err);
    }
  }

  let skills = 0;
  try {
    skills = loadSkills(homePath).length;
  } catch (err) {
    logSystemInfoReadFailure("Failed to count skills", err);
  }

  let templateVersion = "unknown";
  const templateVersionPath = resolve(
    import.meta.dirname, "..", "..", "..", "home", ".matrix-version",
  );
  try {
    if (existsSync(templateVersionPath)) {
      templateVersion = readFileSync(templateVersionPath, "utf-8").trim();
    }
  } catch (err) {
    logSystemInfoReadFailure("Failed to read template version", err);
  }

  let installedVersion = "unknown";
  const installedVersionPath = join(homePath, ".matrix-version");
  try {
    if (existsSync(installedVersionPath)) {
      installedVersion = readFileSync(installedVersionPath, "utf-8").trim();
    }
  } catch (err) {
    logSystemInfoReadFailure("Failed to read installed version", err);
  }

  const rootDisk = readDiskUsage("/");
  const homeDisk = readDiskUsage(homePath);
  const [load1 = 0, load5 = 0, load15 = 0] = loadavg();
  const release = readReleaseInfo();
  const bootstrap = readHostBootstrapAttestation();
  const channel = parseReleaseChannel(release?.channel);
  const updateChannel = readPersistentUpdateChannel()
    ?? parseReleaseChannel(process.env.MATRIX_UPDATE_CHANNEL)
    ?? channel
    ?? "stable";
  const version = getVersion(release);
  const runningVersion = parseSafeSystemVersion(kernelOverrides.runningVersion) ?? version;

  return {
    version,
    runningVersion,
    runtimeCompatibility: RUNNING_RUNTIME_COMPATIBILITY,
    ...(channel ? { channel } : {}),
    updateChannel,
    model: kernelOverrides.model ?? kernel.model,
    effort: kernel.effort,
    image: process.env.MATRIX_IMAGE ?? "unknown",
    runtime: {
      handle: process.env.MATRIX_HANDLE ?? null,
      machineId: process.env.MATRIX_MACHINE_ID ?? null,
      runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "primary",
    },
    capabilities: {
      // Configuration health, not a release flag: true only when the home can
      // construct the real collaboration runtime (S20 / T099).
      collaboration: kernelOverrides.collaborationConfigured
        ?? describeGatewayCollaborationConfiguration(process.env).configured,
      collaborationDirectProtocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION,
    },
    build: kernelOverrides.runningBuild ?? {
      sha: process.env.MATRIX_BUILD_SHA ?? "unknown",
      ref: process.env.MATRIX_BUILD_REF ?? "unknown",
      date: process.env.MATRIX_BUILD_DATE ?? "unknown",
    },
    uptime: Math.floor((Date.now() - startTime) / 1000),
    modules,
    channels,
    skills,
    templateVersion,
    installedVersion,
    startedAt,
    resources: {
      cpuCount: cpus().length,
      loadAverage: [load1, load5, load15],
      memoryTotalBytes: totalmem(),
      memoryFreeBytes: freemem(),
      diskTotalBytes: rootDisk?.totalBytes ?? null,
      diskFreeBytes: rootDisk?.freeBytes ?? null,
      homeDiskTotalBytes: homeDisk?.totalBytes ?? null,
      homeDiskFreeBytes: homeDisk?.freeBytes ?? null,
    },
    release: release && bootstrap
      && release.version === bootstrap.targetBundleVersion
      && (release.sha256 === undefined || release.sha256 === bootstrap.targetBundleSha256)
      && (release.bundleSha256 === undefined
        || release.bundleSha256 === bootstrap.targetBundleSha256)
      // release.json is packed before the archive digest exists. Root bootstrap
      // evidence records the verified installed target; never override a conflict.
      ? { ...release, sha256: bootstrap.targetBundleSha256, bundleSha256: bootstrap.targetBundleSha256, bootstrap }
      : release,
  };
}
