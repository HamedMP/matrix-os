"use client";

import { useCallback, useEffect, useState } from "react";
import type { McpBuiltin, McpBuiltinsControl } from "./BuiltinMcpRows";
import { McpServerConflictError, type McpControlsClient } from "./mcp-controls-client";

/**
 * Host glue shared by Web and Electron (3g.19): loads the built-ins for the selected computer and turns a connected
 * server off, refreshing the list afterwards (also after a stale-revision conflict, so the card shows the current
 * state). A built-in list that fails to load leaves the card on matrix-core alone.
 */
export function useMcpControls(client: McpControlsClient | null, refresh: () => void): {
  builtins: McpBuiltinsControl | undefined;
  onTurnOff: ((serverId: string) => Promise<void>) | undefined;
} {
  const [items, setItems] = useState<McpBuiltin[] | null>(null);
  const [seenClient, setSeenClient] = useState(client);
  if (seenClient !== client) { setSeenClient(client); setItems(null); }

  useEffect(() => {
    if (!client) return;
    let current = true;
    client.listBuiltins().then(
      (list) => { if (current) setItems(list); },
      (failure: unknown) => { console.warn("[mcp-builtins] list failed", failure instanceof Error ? failure.name : "UnknownError"); },
    );
    return () => { current = false; };
  }, [client]);

  const onToggle = useCallback(async (serverId: McpBuiltin["id"], enabled: boolean) => {
    if (!client) throw new Error("offline");
    return client.setBuiltin(serverId, enabled);
  }, [client]);

  const onTurnOff = useCallback(async (serverId: string) => {
    if (!client) throw new Error("offline");
    try {
      await client.turnOff(serverId);
    } catch (failure: unknown) {
      if (failure instanceof McpServerConflictError) refresh();
      throw failure;
    }
    refresh();
  }, [client, refresh]);

  return {
    builtins: client && items ? { items, onToggle } : undefined,
    onTurnOff: client ? onTurnOff : undefined,
  };
}
