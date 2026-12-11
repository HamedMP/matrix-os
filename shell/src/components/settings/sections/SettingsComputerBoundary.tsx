"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useChatContext } from "@/stores/chat-context";
import { useChatDefaultsIdentity, useHostedSettingsSession, type SettingsSession } from "./chat-defaults-session";
import { resolveHostedSettingsComputer } from "./hosted-settings-gateway";

interface SettingsComputer {
  gatewayUrl: string;
  runtimeSlot: string;
  ownerId: string;
  machineId: string | null;
  session: SettingsSession;
  verify(): Promise<void>;
  invalidate(): void;
  fetch: typeof fetch;
}
const Context = createContext<SettingsComputer | null>(null);
export const useSettingsComputer = () => useContext(Context);

/** Every hosted card displays the same physical runtime. A changed app session requires a fresh read before another write. */
export function SettingsComputerBoundary({ children }: { children: ReactNode }) {
  const inherited = useSettingsComputer();
  const identity = useChatDefaultsIdentity();
  const chat = useChatContext();
  if (inherited || !identity) return children;
  if (!identity.userId || !identity.sessionId || !chat?.gatewayUrl || !chat.isCurrentAuthority) return null;
  return <HostedComputer key={JSON.stringify([identity.userId, identity.sessionId, chat.gatewayUrl, chat.authorityKey])}
    ownerId={identity.userId} sessionId={identity.sessionId} gatewayUrl={chat.gatewayUrl} isCurrent={chat.isCurrentAuthority}>{children}</HostedComputer>;
}

function HostedComputer({ gatewayUrl, isCurrent, ownerId, sessionId, children }: {
  gatewayUrl: string; isCurrent: () => boolean; ownerId: string; sessionId: string; children: ReactNode;
}) {
  const session = useHostedSettingsSession({ userId: ownerId, sessionId });
  const [computer, setComputer] = useState<SettingsComputer | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const lifetime = new AbortController();
    const current = () => !lifetime.signal.aborted && isCurrent() && session.isCurrent();
    setComputer(null);
    setFailed(false);
    function invalidate() {
      if (lifetime.signal.aborted) return;
      setFailed(true);
      setComputer(null);
      lifetime.abort();
    }
    async function load() {
      const target = await resolveHostedSettingsComputer(gatewayUrl, lifetime.signal);
      if (!current()) return;
      if (!target) { invalidate(); return; }
      const { gatewayUrl: targetGateway, machineId } = target;
      async function verify() {
        if (!current()) throw new Error("Settings computer changed");
        const selected = await resolveHostedSettingsComputer(gatewayUrl, lifetime.signal);
        if (!current() || !selected || selected.gatewayUrl !== targetGateway || selected.machineId !== machineId) {
          if (current()) invalidate();
          throw new Error("Settings computer changed");
        }
      }
      setComputer({ ...target, ownerId, session, verify, invalidate, async fetch(input, init) {
        const method = init?.method ?? "GET";
        if (method !== "GET" && method !== "HEAD") await verify();
        if (!current()) throw new Error("Settings computer changed");
        return globalThis.fetch(input, { ...init,
          signal: AbortSignal.any([lifetime.signal, init?.signal ?? AbortSignal.timeout(10_000)]) });
      } });
    }
    load().catch((error: unknown) => {
      if (current()) {
        console.warn("[settings] Computer unavailable", error instanceof Error ? error.name : "UnknownError");
        setFailed(true);
      }
    });
    return () => lifetime.abort();
  }, [gatewayUrl, isCurrent, attempt, ownerId, session]);
  if (failed) return <div role="alert">Reload Settings to check the selected computer. <button type="button" className="matrix-ap-button"
    onClick={() => setAttempt(value => value + 1)}>Retry</button></div>;
  if (!computer) return <p role="status">Checking the selected computer…</p>;
  return <Context.Provider value={computer}>{children}</Context.Provider>;
}
