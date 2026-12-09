/**
 * Shared knobs for the section fixture clients (Studio v2 skeleton). A fixture client stands in for the
 * real `@matrix-os/client` namespace until the section's backend layer lands, behind its flag.
 */
export type FixtureScenario = "populated" | "empty" | "error";

export interface FixtureOptions {
  scenario?: FixtureScenario;
  /** Simulated latency per call; 0 in tests. */
  latencyMs?: number;
  /** Fixed clock for deterministic timestamps. */
  now?: () => Date;
}

export class FixtureUnavailableError extends Error {
  constructor() {
    super("unavailable");
    this.name = "FixtureUnavailableError";
  }
}

/** Resolves `value` after the configured latency, or rejects for the error scenario; honors abort. */
export function fixtureCall<T>(options: FixtureOptions, value: () => T, signal?: AbortSignal): Promise<T> {
  const latency = options.latencyMs ?? 0;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const settle = () => {
      signal?.removeEventListener("abort", onAbort);
      if (options.scenario === "error") {
        reject(new FixtureUnavailableError());
        return;
      }
      try {
        resolve(structuredClone(value()));
      } catch (error: unknown) {
        reject(error);
      }
    };
    const timer = latency > 0 ? setTimeout(settle, latency) : null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (!timer) queueMicrotask(settle);
  });
}

/** ISO timestamp `minutesAgo` before `now`. */
export function minutesAgo(now: () => Date, minutes: number): string {
  return new Date(now().getTime() - minutes * 60_000).toISOString();
}
