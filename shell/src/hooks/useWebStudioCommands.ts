"use client";

import { useEffect, useMemo } from "react";
import { studioCommands, useRegistry, visibleEntries } from "@matrix-os/ui/studio";
import { useCommandStore, type Command } from "@/stores/commands";

const PREFIX = "studio:";
const SWITCH_TO_STUDIO = "view:studio";

/**
 * Studio's commands in the Web palettes, which read the shell command store (Web Desktop, Web Canvas and
 * Web Studio's status bar):
 * - the flag-visible `studioCommands` registry (Team's "Open Team" and every other workstream command), so
 *   registered commands are not silently missing on Web; Electron's palette reads the registry directly;
 * - "Switch to Studio" while Desktop or Canvas shows.
 * Kept out of the Studio view folder (D14 view-import ratchet): it is shell glue, not a Studio view.
 */
export function useWebStudioCommands({ available, studioActive, isFlagOn, openStudio }: {
  available: boolean;
  studioActive: boolean;
  isFlagOn: (flag: string) => boolean;
  openStudio: () => void;
}): void {
  const registered = useRegistry(studioCommands);
  const commands = useMemo<Command[]>(() => (available ? visibleEntries(registered, isFlagOn) : []).map((command) => ({
    id: `${PREFIX}${command.id}`,
    label: command.title,
    group: "Actions",
    ...(command.shortcut ? { shortcut: command.shortcut } : {}),
    keywords: [command.group, ...(command.keywords ?? [])],
    execute: () => command.run(),
  })), [available, isFlagOn, registered]);
  useEffect(() => {
    if (commands.length === 0) return;
    const { register, unregister } = useCommandStore.getState();
    register(commands);
    return () => unregister(commands.map((command) => command.id));
  }, [commands]);

  useEffect(() => {
    if (!available || studioActive) return;
    const { register, unregister } = useCommandStore.getState();
    register([{ id: SWITCH_TO_STUDIO, label: "Switch to Studio", group: "View", keywords: ["studio", "view"], execute: openStudio }]);
    return () => unregister([SWITCH_TO_STUDIO]);
  }, [available, studioActive, openStudio]);
}
