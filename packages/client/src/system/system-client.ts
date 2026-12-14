export interface SystemComputerVersion {
  name: string;
  version: string | null;
  /** A newer release on this computer's channel; null when current. */
  availableVersion: string | null;
  /** Updates come from the owner's own operator path, not this page. */
  managedByOwner: boolean;
}

/**
 * Reads what Settings · System needs (spec 2792 LC-26) from the computer's
 * gateway: `/api/system/info` (version, `updateChannel`) and
 * `/api/system/update?channel=` (the latest release). Each surface passes its
 * own transport; this file owns the derivation so Web and Electron agree.
 */
export type SystemJsonGet = (path: string) => Promise<unknown>;
export type SystemJsonPost = (path: string, body: unknown) => Promise<void>;

const CHANNELS = ["dev", "canary", "beta", "stable"] as const;
type Channel = (typeof CHANNELS)[number];
const SAFE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function version(value: unknown): string | null {
  return typeof value === "string" && SAFE_VERSION.test(value.trim()) ? value.trim() : null;
}
function channelOf(value: unknown): Channel | null {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value) ? value as Channel : null;
}

export interface SystemSummary {
  computer: SystemComputerVersion;
  channel: Channel | null;
}

export async function loadSystemSummary(get: SystemJsonGet, computerName = "Main computer"): Promise<SystemSummary> {
  const info = record(await get("/api/system/info"));
  const release = record(info.release);
  const channel = channelOf(info.updateChannel) ?? channelOf(release.channel);
  const installed = version(release.version) ?? version(info.version);
  let availableVersion: string | null = null;
  let managedByOwner = false;
  try {
    const update = record(await get(`/api/system/update?channel=${channel ?? "stable"}`));
    managedByOwner = update.managedByOwner === true;
    if (update.updateAvailable === true) availableVersion = version(record(update.latest).version);
  } catch (error: unknown) {
    // The page still shows the installed version; the update check is optional.
    console.warn("[settings] update check unavailable", error instanceof Error ? error.name : typeof error);
  }
  return { computer: { name: computerName, version: installed, availableVersion, managedByOwner }, channel };
}

/** Starts installing the latest release on the computer's channel (the same request System details sends). */
export function startComputerUpdate(post: SystemJsonPost, channel: Channel | null): Promise<void> {
  return post("/api/system/update", { channel: channel ?? "stable" });
}
