"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/** A request to open a connected server's edit view; the nonce makes a repeat request for the same id count. */
export interface McpEditRequest { id: string; nonce: number }

interface McpEditRequestValue {
  request: McpEditRequest | null;
  open(serverId: string): void;
}

const McpEditRequestContext = createContext<McpEditRequestValue | null>(null);

/**
 * Figma 3g.19 Edit config: links a server's failure card to its row in Connected services on the same MCP page.
 * Pages that list connected servers wrap both in this provider; elsewhere Edit config is hidden.
 */
export function McpEditRequestProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<McpEditRequest | null>(null);
  const open = useCallback((id: string) => setRequest((previous) => ({ id, nonce: (previous?.nonce ?? 0) + 1 })), []);
  const value = useMemo(() => ({ request, open }), [request, open]);
  return <McpEditRequestContext.Provider value={value}>{children}</McpEditRequestContext.Provider>;
}

export function useMcpEditRequest(): McpEditRequestValue | null {
  return useContext(McpEditRequestContext);
}
