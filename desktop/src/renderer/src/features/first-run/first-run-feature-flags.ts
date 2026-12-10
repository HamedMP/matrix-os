import { z } from "zod/v4";
import { STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG, STUDIO_V2_FIRST_RUN_FLAG } from "@matrix-os/contracts/studio";
import type { FeatureFlagSource, FeatureFlagListener } from "@matrix-os/ui/feature-flags";
import { FIRST_RUN_FLAGS_ENDPOINT } from "../../../../shared/first-run-flags";

const KEYS = [STUDIO_V2_FLAG, STUDIO_V2_SHELL_FLAG, STUDIO_V2_FIRST_RUN_FLAG] as const;
const REFRESH_MS = 30_000;
const MAX_LISTENERS = 12;
const MAX_RESPONSE_BYTES = 64 * 1024;
type Flags = Record<(typeof KEYS)[number], boolean>;
const Reply = z.object({
  flags: z.record(z.string(), z.object({ enabled: z.boolean(), failed: z.boolean().optional() })).optional(),
  featureFlags: z.record(z.string(), z.union([z.boolean(), z.string()])).optional(),
  errorsWhileComputingFlags: z.boolean().optional(),
});

async function readReply(response: Response, signal: AbortSignal): Promise<Flags> {
  if (!response.ok || !response.body || signal.aborted) {
    await response.body?.cancel();
    throw new Error("Rollout unavailable");
  }
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch((error: unknown) => {
    console.warn("[first-run] Rollout cleanup failed:", error instanceof Error ? error.name : "UnknownError");
  }); };
  signal.addEventListener("abort", abort, { once: true });
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Rollout response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  const parsed = Reply.safeParse(JSON.parse(text));
  if (!parsed.success || parsed.data.errorsWhileComputingFlags || (!parsed.data.flags && !parsed.data.featureFlags)) {
    throw new Error("Rollout unavailable");
  }
  const data = parsed.data;
  return Object.fromEntries(KEYS.map(key => [key, data.flags
    ? data.flags[key]?.enabled === true && data.flags[key]?.failed !== true
    : data.featureFlags?.[key] === true])) as Flags;
}

/**
 * FirstRunGate's public rollout read, separate from account-owned Support. No SDK initialization,
 * analytics, person properties, credentials or persisted flag/identity cache. The existing app relay
 * admits this before auth. A mounted gate follows kills and forgets everything on disposal.
 */
export function createFirstRunFeatureFlagSource(platformHost: string): FeatureFlagSource | undefined {
  const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) return undefined;
  let endpoint: string;
  try {
    const url = new URL(platformHost);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
    endpoint = new URL(FIRST_RUN_FLAGS_ENDPOINT, url.origin).toString();
  } catch (error: unknown) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
  const listeners = new Set<{ key: keyof Flags; listener: FeatureFlagListener }>();
  let generation = 0;
  let anonymousId: string | null = null;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolved = false;
  let values: Flags | undefined;

  const refresh = async () => {
    const current = generation;
    const isCurrent = () => current === generation && listeners.size > 0;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3_000)]);
    controller = request;
    let next: Flags | undefined;
    try {
      anonymousId ??= crypto.randomUUID();
      const response = await fetch(endpoint, {
        method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ token, distinct_id: anonymousId, flag_keys: KEYS }),
      });
      if (!isCurrent()) { await response.body?.cancel(); return; }
      next = await readReply(response, signal);
    } catch (error: unknown) {
      if (isCurrent()) console.warn("[first-run] Rollout unavailable:", error instanceof Error ? error.name : "UnknownError");
    }
    if (!isCurrent()) return;
    resolved = true;
    values = next;
    for (const subscription of [...listeners]) {
      if (isCurrent()) subscription.listener(next?.[subscription.key]);
    }
    if (isCurrent()) timer = setTimeout(() => { timer = null; void refresh(); }, REFRESH_MS);
  };
  return {
    subscribe(key, listener) {
      if (!KEYS.some(allowed => allowed === key)) { listener(false); return () => undefined; }
      // One gate uses three subscriptions. Reject excess consumers rather than evict a live kill switch.
      if (listeners.size >= MAX_LISTENERS) throw new Error("Too many first-run rollout listeners");
      const subscription = { key: key as keyof Flags, listener };
      listeners.add(subscription);
      if (resolved) listener(values?.[subscription.key]);
      if (listeners.size === 1) void refresh();
      return () => {
        listeners.delete(subscription);
        if (listeners.size > 0) return;
        generation += 1;
        controller?.abort();
        controller = null;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        values = undefined;
        resolved = false;
        anonymousId = null;
      };
    },
  };
}
