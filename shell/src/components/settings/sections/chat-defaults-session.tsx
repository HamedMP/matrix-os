"use client";

import { useMemo } from "react";
import { useClerk } from "@clerk/nextjs";

export interface SettingsSession {
  key: string;
  isCurrent(): boolean;
  token(): Promise<string>;
}

export function useHostedSettingsSession({ userId, sessionId }: { userId: string; sessionId: string }): SettingsSession {
  const clerk = useClerk();
  return useMemo(() => {
    const isCurrent = () => clerk.user?.id === userId && clerk.session?.id === sessionId;
    return {
      key: JSON.stringify([userId, sessionId]),
      isCurrent,
      async token() {
        const source = clerk.session;
        if (!source || !isCurrent()) throw new Error("Computer session changed");
        const token = await source.getToken();
        if (!token || !isCurrent()) throw new Error("Computer session changed");
        return token;
      },
    };
  }, [clerk, userId, sessionId]);
}
