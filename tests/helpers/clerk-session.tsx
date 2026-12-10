import React, { createContext, useContext, useMemo, type ReactNode } from "react";

interface Session {
  userId: string;
  sessionId: string;
}

const ClerkSessionContext = createContext<(Session & { isLoaded: boolean }) | null>(null);

export function TestClerkSession({ userId, sessionId, children }: Session & { children: ReactNode }) {
  const value = useMemo(() => ({ userId, sessionId, isLoaded: true }), [userId, sessionId]);
  return <ClerkSessionContext.Provider value={value}>{children}</ClerkSessionContext.Provider>;
}

export function useTestClerkAuth() {
  const auth = useContext(ClerkSessionContext);
  if (!auth) throw new Error("useAuth requires a Clerk session provider");
  return auth;
}
