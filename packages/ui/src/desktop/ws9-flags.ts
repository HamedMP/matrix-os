"use client";

import { useEffect, useState } from "react";
import { z } from "zod/v4";

// swarm-stub: `client.flags.get(name)` from WS-2 (spec 2773 F2). Reads the gateway's
// WS-9 flag decision (`GET /api/ws9/flags`) so renderers and routes agree. It fails
// closed: no answer means every WS-9 surface stays on today's UI.

export const Ws9FlagsSchema = z.object({
  flags: z.object({
    studio_v2: z.boolean(),
    studio_v2_ws9: z.boolean(),
    ws9_routed_browser_kill: z.boolean(),
    ws9_file_transfer_kill: z.boolean(),
  }),
});

export type Ws9Flags = z.infer<typeof Ws9FlagsSchema>["flags"];

export const WS9_FLAGS_OFF: Ws9Flags = Object.freeze({
  studio_v2: false,
  studio_v2_ws9: false,
  ws9_routed_browser_kill: false,
  ws9_file_transfer_kill: false,
});

const TTL_MS = 60_000;
const MAX_ENTRIES = 16;
const cache = new Map<string, { at: number; flags: Ws9Flags }>();

/**
 * `key` names the computer (gateway URL or runtime slot); `load` fetches
 * `/api/ws9/flags` on it. Returns null until the first answer.
 */
export function useWs9Flags(key: string | null, load: (() => Promise<unknown>) | null): Ws9Flags | null {
  const cached = key ? cache.get(key) : undefined;
  const [flags, setFlags] = useState<Ws9Flags | null>(cached && Date.now() - cached.at < TTL_MS ? cached.flags : null);
  // Re-check after each TTL while mounted, so a kill switch reaches open windows, not only new ones.
  const [revalidation, setRevalidation] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setRevalidation((count) => count + 1), TTL_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!key || !load) {
      setFlags(WS9_FLAGS_OFF);
      return;
    }
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) {
      setFlags(hit.flags);
      return;
    }
    let cancelled = false;
    void load().then((raw) => {
      const parsed = Ws9FlagsSchema.safeParse(raw);
      const next = parsed.success ? parsed.data.flags : WS9_FLAGS_OFF;
      cache.delete(key);
      cache.set(key, { at: Date.now(), flags: next });
      while (cache.size > MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      if (!cancelled) setFlags(next);
    }).catch((error: unknown) => {
      console.debug("[ws9] Flags unavailable, WS-9 surfaces stay off:", error instanceof Error ? error.name : "UnknownError");
      if (!cancelled) setFlags(WS9_FLAGS_OFF);
    });
    return () => { cancelled = true; };
  }, [key, load, revalidation]);

  return flags;
}

export function resetWs9FlagsCacheForTests(): void {
  cache.clear();
}
