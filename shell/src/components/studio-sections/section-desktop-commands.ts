"use client";

import { useEffect, useMemo } from "react";
import { useCommandStore } from "@/stores/commands";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";
import { useWebDesktopBrowserRunNavigation } from "@/components/browser-runs/use-web-desktop-browser-runs";

/**
 * Web Desktop / Web Canvas ⌘K entries for the Studio v2 section skeletons. Studio registers its own
 * commands; these open the same surfaces as built-in windows. One line per section, each behind the
 * section's flag (hidden, never disabled, while it is off).
 */
export interface SectionDesktopCommand {
  id: string;
  label: string;
  path: `__${string}__`;
  flag: string;
  /** Ancestor flags that must also be on (spec program flags). */
  requires?: readonly string[];
  keywords: string[];
}

export const SECTION_DESKTOP_COMMANDS: readonly SectionDesktopCommand[] = [
  {
    id: "app:__browser-runs__", label: "Browser runs", path: "__browser-runs__", flag: "browser_agent_runs", requires: ["studio_v2", "studio_v2_ws9"],
    keywords: ["agent browser", "browser use", "approvals"],
  },
  { id: "app:__mission-control__", label: "Board", path: "__mission-control__", flag: "agents_mission_control", keywords: ["mission control", "goals", "fleet", "swarm"] },
  { id: "app:__academy__", label: "Academy", path: "__academy__", flag: "studio_v2_academy", keywords: ["learn", "lessons", "tracks", "skills"] },
  { id: "app:__add-computer__", label: "Add a computer", path: "__add-computer__", flag: "studio_v2_compute_nodes", keywords: ["pair", "join", "node", "ssh", "tailscale"] },
  { id: "app:__setup-import__", label: "Bring your setup", path: "__setup-import__", flag: "studio_v2_setup_import", keywords: ["import", "migrate", "claude code", "codex"] },
];

/** Registers each section command whose flags are on; re-runs when flags resolve or change. */
export function useStudioSectionCommands(open: (path: string, name: string) => void): void {
  const register = useCommandStore((state) => state.register);
  const unregister = useCommandStore((state) => state.unregister);
  const isFlagOn = useShellFlagLookup();
  useWebDesktopBrowserRunNavigation(open); // WS-9 agent browser use: Watch and Take control routes
  const enabledKey = SECTION_DESKTOP_COMMANDS
    .filter((command) => isFlagOn(command.flag) && (command.requires ?? []).every((flag) => isFlagOn(flag)))
    .map((command) => command.id).join(",");
  const enabled = useMemo(() => SECTION_DESKTOP_COMMANDS.filter((command) => enabledKey.split(",").includes(command.id)), [enabledKey]);
  useEffect(() => {
    if (enabled.length === 0) return;
    register(enabled.map((command) => ({
      id: command.id, label: command.label, group: "Apps" as const, keywords: command.keywords, execute: () => open(command.path, command.label),
    })));
    return () => unregister(enabled.map((command) => command.id));
  }, [enabled, open, register, unregister]);
}
