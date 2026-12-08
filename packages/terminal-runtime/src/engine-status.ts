// Which engine new workspaces take, and whether herdr-core is ready (spec 2772 A1, E2).
import {
  TerminalEngineSchema,
  TerminalEngineStatusSchema,
  type HerdrCoreStatus,
  type TerminalEngine,
  type TerminalEngineStatus,
} from "@matrix-os/contracts/terminal-engine";
import { engineSessionName, storedTabEngine } from "./engine-routing-adapter.js";
import type { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import type { TerminalWorkspaceStore } from "./workspace-store.js";
import { HerdrCoreUnavailableError, type HerdrCoreHandle } from "./herdr-core-service.js";

/** Zellij stays the default until the flip layer (A6). */
export const DEFAULT_TERMINAL_ENGINE: TerminalEngine = "zellij";
/** A probe answer is reused this long, so status polling cannot hammer the core. */
const STATUS_CACHE_MS = 2_000;

/** `MATRIX_TERMINAL_ENGINE=herdr|zellij`; anything else keeps the default and says so once. */
export function resolveTerminalEngine(env: Partial<Record<string, string | undefined>>): TerminalEngine {
  const raw = env.MATRIX_TERMINAL_ENGINE?.trim().toLowerCase();
  if (!raw) return DEFAULT_TERMINAL_ENGINE;
  const parsed = TerminalEngineSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  console.warn("[terminal-runtime] ignoring unknown MATRIX_TERMINAL_ENGINE; using", DEFAULT_TERMINAL_ENGINE);
  return DEFAULT_TERMINAL_ENGINE;
}

/**
 * Why herdr terminals are not healthy after an update, for
 * `matrix-terminal-runtime --herdr-health-check`; null when they are. A core
 * left on another version, or saved tabs whose terminals are gone, is a
 * failure. A host that has no herdr-core, or whose core is simply not running,
 * is healthy: nothing was lost.
 */
export function herdrHealthFailure(status: TerminalEngineStatus | null): "herdr_core_incompatible" | "herdr_terminals_lost" | null {
  if (!status) return null;
  if (!status.herdr.ready) return status.herdr.reason === "incompatible" ? "herdr_core_incompatible" : null;
  return status.herdr.lostTerminals ? "herdr_terminals_lost" : null;
}

export interface EngineStatusReporter {
  status(): Promise<TerminalEngineStatus>;
  health(): Promise<string | null>;
}

export function createEngineStatusReporter(options: {
  engine: TerminalEngine;
  bindings?: { store: TerminalWorkspaceStore; herdr?: HerdrCoreRuntimeAdapter | undefined };
  /** Resolves when the core answers its handshake; rejects with HerdrCoreUnavailableError otherwise. */
  probe(): Promise<HerdrCoreHandle>;
  /** `TerminalRuntime.lostTerminals`: saved tabs found with no terminal and no exit record. */
  lostTerminals?: () => number;
  now?: () => number;
}): EngineStatusReporter {
  const now = options.now ?? Date.now;
  let cached: { at: number; value: TerminalEngineStatus } | null = null;
  let inflight: Promise<TerminalEngineStatus> | null = null;

  async function observe(): Promise<TerminalEngineStatus> {
    let herdr: HerdrCoreStatus;
    try {
      const handle = await options.probe();
      const lostTerminals = Math.min(1_000_000, options.lostTerminals?.() ?? 0);
      herdr = { ready: true, version: handle.version, managed: handle.managed, ...(lostTerminals > 0 ? { lostTerminals } : {}) };
    } catch (error: unknown) {
      herdr = {
        ready: false,
        reason: error instanceof HerdrCoreUnavailableError ? error.reason : "unavailable",
      };
      if (!(error instanceof HerdrCoreUnavailableError)) {
        console.warn("[terminal-runtime] herdr-core probe failed:", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return TerminalEngineStatusSchema.parse({
      engine: options.engine,
      herdr,
      observedAt: new Date(now()).toISOString(),
    });
  }

  return {
    async health() {
      if (!options.bindings) throw new Error("Terminal binding inventory unavailable");
      const status = await observe();
      const failure = herdrHealthFailure(status);
      if (failure) return failure;
      if (options.lostTerminals?.()) return "herdr_terminals_lost";
      const expected = new Map<string, { tabId: number | null; paneId: string | null }>();
      for (const workspace of await options.bindings.store.listRuntimeWorkspaces(true)) {
        const session = engineSessionName(workspace.zellijSessionName, "herdr");
        for (const tab of Object.values(workspace.tabs)) {
          const key = `${session}:${tab.zellijTabName}`;
          if (tab.previousEngine === "herdr") {
            if (!tab.previousBinding) return "herdr_terminals_unverified";
            if (expected.has(key)) return "herdr_terminals_unverified";
            expected.set(key, tab.previousBinding);
          } else if (storedTabEngine(workspace, tab) === "herdr" && tab.status !== "exited" && tab.status !== "failed"
            && !(tab.status === "starting" && tab.zellijPaneId === null && tab.zellijTabId === null)) {
            if (expected.has(key)) return "herdr_terminals_unverified";
            expected.set(key, { tabId: tab.zellijTabId, paneId: tab.zellijPaneId });
          }
        }
      }
      if (!expected.size) return null;
      if (!status.herdr.ready || !options.bindings.herdr) return "herdr_terminals_unverified";
      const matched = new Set<string>();
      for (const holder of await options.bindings.herdr.liveBindings()) {
        const key = `${holder.session}:${holder.name}`;
        const binding = expected.get(key);
        if (!binding) continue;
        if (matched.has(key) || binding.tabId !== holder.tabId || binding.paneId !== holder.paneId) return "herdr_terminals_unverified";
        matched.add(key);
      }
      return matched.size === expected.size ? null : "herdr_terminals_unverified";
    },
    status() {
      if (cached && now() - cached.at < STATUS_CACHE_MS) return Promise.resolve(cached.value);
      // Single-flight: concurrent readers share one probe.
      inflight ??= observe().then((value) => {
        cached = { at: now(), value };
        return value;
      }).finally(() => { inflight = null; });
      return inflight;
    },
  };
}
