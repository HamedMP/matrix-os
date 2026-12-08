"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";
import { currentAiCreditRuntimeSlot } from "@/lib/ai-credit-checkout";

export interface SettingsSession {
  key: string;
  isCurrent(): boolean;
  token(): Promise<string>;
}
type HostedIdentity = { userId: string | null | undefined; sessionId: string | null | undefined };
const Context = createContext<(HostedIdentity & { runtimeSlot: string }) | null>(null);
export const useChatDefaultsIdentity = () => useContext(Context);

/** Mounted only by the managed, Clerk-authenticated shell. Native and self-hosted runtimes use their existing transport. */
export function HostedChatDefaultsSession({ userId, sessionId, children }: HostedIdentity & { children: ReactNode }) {
  const [runtimeSlot] = useState(currentAiCreditRuntimeSlot);
  const identity = useMemo(() => ({ userId, sessionId, runtimeSlot }), [userId, sessionId, runtimeSlot]);
  return <Context.Provider value={identity}>{children}</Context.Provider>;
}

export function useHostedSettingsSession({ userId, sessionId }: HostedIdentity): SettingsSession {
  const clerk = useClerk();
  return useMemo(() => {
    const isCurrent = () => Boolean(userId && sessionId && clerk.user?.id === userId && clerk.session?.id === sessionId);
    return {
      key: JSON.stringify([userId, sessionId]),
      isCurrent,
      async token() {
        const source = clerk.session;
        if (!source || !isCurrent()) throw new Error("Chat settings session changed");
        const token = await source.getToken();
        if (!token || !isCurrent()) throw new Error("Chat settings session changed");
        return token;
      },
    };
  }, [clerk, userId, sessionId]);
}
