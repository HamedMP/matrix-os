"use client";

import { useEffect } from "react";
import { useCommandStore } from "@/stores/commands";
import { registerBrainStudio } from "@matrix-os/ui/brain-studio";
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
    let removeStudio: (() => void) | null = null;
    createShellBrainClient().status().then((status) => {
      if (cancelled || !status.enabled) return;
      // The Studio rail and ⌘K registries (WS-3); the legacy ⌘K entry below stays until the Studio shell renders them.
      removeStudio = registerBrainStudio({ openBrain: () => open("__brain__", "Brain") });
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
      removeStudio?.();
      unregister([BRAIN_COMMAND_ID]);
    };
  }, [open, register, unregister]);
}
