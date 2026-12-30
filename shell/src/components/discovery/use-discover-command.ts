"use client";

import { useEffect } from "react";
import { useCommandStore } from "@/stores/commands";
import { getGatewayUrl } from "@/lib/gateway";

export const DISCOVER_PATH = "__discover__";
const COMMAND_ID = "action:open-discover";

/**
 * Registers "Open Discover" in ⌘K only when the gateway answers Discover's
 * status (flags `studio_v2 && studio_v2_discover` on). With the flags off the
 * command, and so the window's entry point, is absent.
 */
export function useDiscoverCommand(open: (path: string, name?: string) => void): void {
  const register = useCommandStore((s) => s.register);
  const unregister = useCommandStore((s) => s.unregister);
  useEffect(() => {
    const controller = new AbortController();
    let registered = false;
    void (async () => {
      try {
        const response = await fetch(`${getGatewayUrl()}/api/discovery/status`, { credentials: "include", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        if (!response.ok || controller.signal.aborted) return;
        register([{ id: COMMAND_ID, label: "Open Discover", group: "Actions", keywords: ["discover", "discovery", "interviews", "automate", "opportunities", "sop"], execute: () => open(DISCOVER_PATH, "Discover") }]);
        registered = true;
      } catch (error: unknown) {
        if (!controller.signal.aborted) console.warn("[discover] status unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    })();
    return () => {
      controller.abort();
      if (registered) unregister([COMMAND_ID]);
    };
  }, [open, register, unregister]);
}
