"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";

export interface SettingsSession {
  key: string;
  isCurrent(): boolean;
  token(): Promise<string>;
}
type HostedIdentity = { userId: string | null | undefined; sessionId: string | null | undefined; session?: SettingsSession };
const Context = createContext<HostedIdentity | null>(null);
export const useChatDefaultsIdentity = () => useContext(Context);

/** Mounted only by the managed, Clerk-authenticated shell. Native and self-hosted runtimes use their existing transport. */
export function HostedChatDefaultsSession({ userId, sessionId, session, children }: HostedIdentity & { children: ReactNode }) {
  const identity = useMemo(() => ({ userId, sessionId, session }), [userId, sessionId, session]);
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
