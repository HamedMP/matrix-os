import { ProviderLocalAcpAgentsSchema, type ChatDefaultsWriteTarget, type ProviderDiscoveredHarnessId,
  type ProviderHarnessDiscovery, type ProviderHarnessPathInputSchema, type ProviderLocalAcpAgent } from "@matrix-os/contracts";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import type { z } from "zod/v4";
import { discoverHarnessBinaries, harnessDiscoveryPreview, validateHarnessExecutable, type HarnessBinaryDiscoveryInput } from "./harness-binary-discovery.js";
import { createHarnessPathRepository, type HarnessPathSettings } from "./harness-path-repository.js";
import { ProviderSettingsStoreError } from "./provider-settings-errors.js";

const ACP_SETTINGS_MAX_BYTES = 16_384;
const DISCOVERY_TTL_MS = 60_000;
const MIN_EXPLICIT_REFRESH_MS = 2_000;

async function localAcpAgents(configHome: string): Promise<ProviderLocalAcpAgent[]> {
  try {
    const file = await open(join(configHome, "system", "acp-agents.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      const uid = process.getuid?.();
      if (!stat.isFile() || stat.size > ACP_SETTINGS_MAX_BYTES || (stat.mode & 0o022) !== 0 || (uid !== undefined && stat.uid !== uid)) {
        throw new Error("Unsafe ACP settings file");
      }
      const buffer = Buffer.alloc(ACP_SETTINGS_MAX_BYTES + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > ACP_SETTINGS_MAX_BYTES) throw new Error("ACP settings too large");
      return ProviderLocalAcpAgentsSchema.parse(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")));
    } finally { await file.close(); }
  } catch (error) {
    if (!(error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT")) {
      console.warn("[harness-discovery] local ACP settings unavailable", error instanceof Error ? error.name : typeof error);
    }
    return [];
  }
}

export interface HarnessDiscoveryRuntime {
  snapshot(options: { canSetPath: boolean; refresh: boolean }): ProviderHarnessDiscovery;
  setPath(id: ProviderDiscoveredHarnessId, input: z.infer<typeof ProviderHarnessPathInputSchema>): Promise<{ revision: number }>;
}

interface RuntimeOptions extends Omit<HarnessBinaryDiscoveryInput, "acpAgents" | "overrides"> {
  db: Kysely<any> | null;
  ownerId: string | null;
  scope(): ChatDefaultsWriteTarget | null;
  configHome: string;
}

export function createHarnessDiscoveryRuntime(options: RuntimeOptions): HarnessDiscoveryRuntime {
  const repository = options.db ? createHarnessPathRepository(options.db) : null;
  const initial: Omit<ProviderHarnessDiscovery, "canSetPath"> = {
    state: "checking", revision: 0, harnesses: harnessDiscoveryPreview({}),
  };
  let visible = initial;
  let running: Promise<void> | null = null;
  let settingsKey: string | null = null;
  let generation = 0;
  let refreshedAt = 0;
  const scope = () => {
    const current = options.scope();
    return current && current.ownerId === options.ownerId ? current : null;
  };
  const keyOf = (value: ChatDefaultsWriteTarget | null) => value ? JSON.stringify(value) : null;
  function invalidate(nextKey: string | null, settings?: HarnessPathSettings) {
    generation++;
    refreshedAt = 0;
    settingsKey = nextKey;
    visible = settings ? { state: "checking", revision: settings.revision, harnesses: harnessDiscoveryPreview({ overrides: settings.overrides }) } : initial;
  }
  function refresh(target: ChatDefaultsWriteTarget | null, force: boolean) {
    if (running || Date.now() - refreshedAt < (force ? MIN_EXPLICIT_REFRESH_MS : DISCOVERY_TTL_MS)) return;
    const started = generation;
    const read = target && repository ? repository.read(target) : Promise.resolve({ revision: 0, overrides: {} });
    running = Promise.all([read, localAcpAgents(options.configHome)]).then(async ([settings, acpAgents]) => {
      const harnesses = await discoverHarnessBinaries({ ...options, overrides: settings.overrides, acpAgents });
      if (generation === started) visible = { state: "ready", revision: settings.revision, harnesses };
    }).catch((error: unknown) => {
      if (generation === started && visible.state === "checking") visible = { ...visible, state: "unavailable" };
      console.warn("[harness-discovery] inventory unavailable", error instanceof Error ? error.name : typeof error);
    }).finally(() => {
      if (generation === started) refreshedAt = Date.now();
      running = null;
    });
  }
  return {
    snapshot({ canSetPath, refresh: force }) {
      const target = scope();
      const key = keyOf(target);
      if (settingsKey !== key) invalidate(key);
      refresh(target, force);
      return { ...visible, canSetPath: Boolean(canSetPath && target && repository) };
    },
    async setPath(id, { path, baseRevision }) {
      const target = scope();
      if (!target || !repository) throw new ProviderSettingsStoreError("runtime_unavailable", 503);
      const acpAgents = id.startsWith("acp:") ? await localAcpAgents(options.configHome) : [];
      if (!harnessDiscoveryPreview({ acpAgents }).some(row => row.id === id)) throw new ProviderSettingsStoreError("not_found", 404);
      if (path !== null && !await validateHarnessExecutable(options.home, path)) throw new ProviderSettingsStoreError("invalid_request", 400);
      const saved = await repository.write(target, id, path, baseRevision);
      invalidate(keyOf(target), saved);
      refresh(target, true);
      return { revision: saved.revision };
    },
  };
}
