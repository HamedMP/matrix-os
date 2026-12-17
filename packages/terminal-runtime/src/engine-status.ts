// Which engine new workspaces take, and whether herdr-core is ready (spec 2772 A1, E2).
import {
  TerminalEngineSchema,
  TerminalEngineStatusSchema,
  type HerdrCoreStatus,
  type TerminalEngine,
  type TerminalEngineStatus,
} from "@matrix-os/contracts/terminal-engine";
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

export interface EngineStatusReporter {
  status(): Promise<TerminalEngineStatus>;
}

export function createEngineStatusReporter(options: {
  engine: TerminalEngine;
  /** Resolves when the core answers its handshake; rejects with HerdrCoreUnavailableError otherwise. */
  probe(): Promise<HerdrCoreHandle>;
  now?: () => number;
}): EngineStatusReporter {
  const now = options.now ?? Date.now;
  let cached: { at: number; value: TerminalEngineStatus } | null = null;
  let inflight: Promise<TerminalEngineStatus> | null = null;

  async function observe(): Promise<TerminalEngineStatus> {
    let herdr: HerdrCoreStatus;
    try {
      const handle = await options.probe();
      herdr = { ready: true, version: handle.version, managed: handle.managed };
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
