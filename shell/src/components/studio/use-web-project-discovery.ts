import { useEffect, useEffectEvent } from "react";
import { z } from "zod/v4";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { parseTerminalRefKey } from "../terminal/terminal-session-id";
import type { WebTerminalSession } from "./web-studio-terminals";

const BATCH_SIZE = 12;
const INVENTORY_LIMIT = 2_048;
const INTERVAL_MS = 5_000;
const ResponseSchema = z.object({ projects: z.array(z.object({ projectId: z.string().min(1) })).max(BATCH_SIZE) });

function exactTargets(sessions: readonly WebTerminalSession[]) {
  return sessions.flatMap((session) => {
    if (session.status !== "active" || !session.incarnation) return [];
    const ref = parseTerminalRefKey(session.name);
    if (!ref) return [];
    const cwd = session.currentFolder?.incarnation === session.incarnation ? session.currentFolder.cwd : session.cwd;
    return [{ key: JSON.stringify([session.name, session.incarnation, cwd]), target: { ...ref, incarnation: session.incarnation } }];
  }).slice(0, INVENTORY_LIMIT);
}

/** Probe an owner runtime's verified live terminals. The runtime verifies Git and registers the Project. */
export function useWebProjectDiscovery(binding: HostedWebTerminalBinding | null | undefined, sessions: readonly WebTerminalSession[], ready: boolean, refresh: () => void) {
  const targets = useEffectEvent(() => exactTargets(sessions));
  const ownsBinding = useEffectEvent((captured: HostedWebTerminalBinding) => binding === captured);
  const refreshProjects = useEffectEvent(refresh);
  useEffect(() => {
    if (!binding || !ready || binding.signal.aborted) return;
    const lifetime = new AbortController();
    const seen = new Set<string>();
    let active = false;
    let routeUnavailable = false;
    const current = () => !lifetime.signal.aborted && !binding.signal.aborted && ownsBinding(binding);
    const probe = async () => {
      if (!current() || active || routeUnavailable || document.visibilityState === "hidden") return;
      const live = targets();
      const liveKeys = new Set(live.map(({ key }) => key));
      for (const key of seen) if (!liveKeys.has(key)) seen.delete(key);
      const batch = live.filter(({ key }) => !seen.has(key)).slice(0, BATCH_SIZE);
      if (batch.length === 0) return;
      active = true;
      try {
        const response = await binding.requestWhen("/api/projects/terminal-discovery", {
          method: "POST", body: { terminals: batch.map(({ target }) => target) }, signal: lifetime.signal, timeoutMs: 10_000,
        }, () => {
          if (!current()) return false;
          const latest = new Set(targets().map(({ key }) => key));
          return batch.every(({ key }) => latest.has(key));
        });
        if (!response || !current()) return;
        routeUnavailable = response.status === 404 || response.status === 405;
        if (!response.ok) return;
        const confirmed = ResponseSchema.parse(await response.json());
        if (!current()) return;
        for (const { key } of batch) seen.add(key);
        if (confirmed.projects.length > 0) refreshProjects();
      } catch (error: unknown) {
        if (current()) console.warn("[studio] project discovery unavailable:", error instanceof Error ? error.name : "unknown");
      } finally {
        active = false;
      }
    };
    void probe();
    const timer = setInterval(() => { void probe(); }, INTERVAL_MS);
    return () => { lifetime.abort(); clearInterval(timer); };
  }, [binding, ready]);
}
