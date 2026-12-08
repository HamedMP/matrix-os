"use client";

import { useEffect } from "react";
import { useCommandStore } from "@/stores/commands";
import { createShellBrainClient } from "./shell-brain-client";

const BRAIN_COMMAND_ID = "app:__brain__";

/**
 * Adds "Brain" to ⌘K once the gateway reports Brain enabled (`studio_v2` + `studio_v2_brain`).
 * With the flags off the gateway answers 503 and nothing is registered.
 * swarm-stub: registerRailItem from WS-3 replaces this entry point with the rail item.
 */
export function useBrainCommand(open: (path: string, name: string) => void): void {
  const register = useCommandStore((state) => state.register);
  const unregister = useCommandStore((state) => state.unregister);
  useEffect(() => {
    let cancelled = false;
    createShellBrainClient().status().then((status) => {
      if (cancelled || !status.enabled) return;
      register([{
        id: BRAIN_COMMAND_ID, label: "Brain", group: "Apps", icon: "/icons/brain.png",
        keywords: ["brain", "notes", "vault", "second brain"],
        execute: () => open("__brain__", "Brain"),
      }]);
    }).catch((error: unknown) => {
      // Off or unreachable: Brain simply isn't offered.
      if (!cancelled) console.debug("[brain] status unavailable:", error instanceof Error ? error.name : typeof error);
    });
    return () => {
      cancelled = true;
      unregister([BRAIN_COMMAND_ID]);
    };
  }, [open, register, unregister]);
}
