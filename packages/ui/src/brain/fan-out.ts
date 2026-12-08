import type { BrainSearchGroup, BrainSearchResponse } from "@matrix-os/contracts/brain";

/**
 * Search across the owner's computers (spec 7A-L6). Each computer is asked once with its own 800 ms
 * budget; a slow or offline one is reported as such, so the header never claims "all searched" when
 * it was not. Bounded: at most 8 computers per search and a 256-entry LRU cache of answers.
 *
 * `computers` comes from the host: WS-3's `clientFor(computerId)` (over WS-2 `client.computer(slot)`)
 * once it lands; until then a host passes only this computer and the chips stay hidden.
 */
export interface BrainComputer {
  id: string;
  name: string;
  search(q: string, limit: number, signal: AbortSignal): Promise<BrainSearchResponse>;
}

export type BrainComputerStatus = "searched" | "timed_out" | "offline" | "skipped";

export interface BrainFanOutResult {
  response: BrainSearchResponse;
  computers: Array<{ id: string; name: string; status: BrainComputerStatus; matches?: number }>;
  allSearched: boolean;
}

export const BRAIN_FAN_OUT_TIMEOUT_MS = 800;
export const BRAIN_FAN_OUT_MAX_COMPUTERS = 8;
export const BRAIN_FAN_OUT_CACHE_ENTRIES = 256;

class TimedOut extends Error {}

function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { controller.abort(); reject(new TimedOut()); }, ms);
    run(controller.signal).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

function merge(query: string, answers: readonly BrainSearchResponse[], limit: number, durationMs: number): BrainSearchResponse {
  const groups = new Map<BrainSearchGroup["type"], BrainSearchGroup>();
  const searched: Record<string, number> = {};
  const unavailable = new Map<string, BrainSearchResponse["unavailable"][number]>();
  for (const answer of answers) {
    for (const group of answer.groups) {
      const merged = groups.get(group.type) ?? { type: group.type, total: 0, results: [] };
      merged.total += group.total;
      merged.results = [...merged.results, ...group.results];
      groups.set(group.type, merged);
    }
    for (const [type, count] of Object.entries(answer.searched)) searched[type] = (searched[type] ?? 0) + count;
    for (const item of answer.unavailable) unavailable.set(`${item.type}:${item.reason}`, item);
  }
  for (const group of groups.values()) {
    group.results = group.results.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, limit);
  }
  return { query, groups: [...groups.values()], searched, unavailable: [...unavailable.values()], durationMs };
}

export function createBrainFanOut(options: {
  computers: () => readonly BrainComputer[];
  timeoutMs?: number;
  now?: () => number;
}) {
  const timeoutMs = options.timeoutMs ?? BRAIN_FAN_OUT_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  // Map insertion order is the LRU order: a hit is re-inserted, the oldest key is evicted first.
  const cache = new Map<string, BrainFanOutResult>();

  async function search(q: string, limit: number): Promise<BrainFanOutResult> {
    const all = options.computers();
    const asked = all.slice(0, BRAIN_FAN_OUT_MAX_COMPUTERS);
    const key = `${all.map((computer) => computer.id).join(",")}\u0000${limit}\u0000${q}`;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const started = now();
    const settled = await Promise.allSettled(asked.map((computer) => withTimeout((signal) => computer.search(q, limit, signal), timeoutMs)));
    const answers: BrainSearchResponse[] = [];
    const computers: BrainFanOutResult["computers"] = asked.map((computer, i) => {
      const outcome = settled[i]!;
      if (outcome.status === "fulfilled") {
        answers.push(outcome.value);
        return { id: computer.id, name: computer.name, status: "searched", matches: outcome.value.groups.reduce((sum, group) => sum + group.total, 0) };
      }
      return { id: computer.id, name: computer.name, status: outcome.reason instanceof TimedOut ? "timed_out" : "offline" };
    });
    for (const computer of all.slice(BRAIN_FAN_OUT_MAX_COMPUTERS)) computers.push({ id: computer.id, name: computer.name, status: "skipped" });
    const result: BrainFanOutResult = {
      response: merge(q, answers, limit, Math.max(0, now() - started)),
      computers,
      allSearched: computers.every((computer) => computer.status === "searched"),
    };
    // Only complete answers are cached, so an offline computer is asked again next time.
    if (result.allSearched) {
      cache.set(key, result);
      while (cache.size > BRAIN_FAN_OUT_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    }
    return result;
  }

  return { search, cacheSize: () => cache.size, clear: () => cache.clear() };
}
