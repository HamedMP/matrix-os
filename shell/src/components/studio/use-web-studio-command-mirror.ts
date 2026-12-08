"use client";

import { useEffect, useMemo } from "react";
import { studioCommands, useRegistry, visibleEntries } from "@matrix-os/ui/studio";
import { useCommandStore, type Command } from "@/stores/commands";

const PREFIX = "studio:";

/**
 * Mirrors the flag-visible `studioCommands` registry into the shell command store, which every Web palette
 * reads (Web Desktop, Web Canvas and Web Studio's status bar). Without it, workstream commands such as
 * Team's "Open Team" were registered but never listed on Web. Electron's palette reads the registry directly.
 */
export function useWebStudioCommandMirror(enabled: boolean, isFlagOn: (flag: string) => boolean): void {
  const registered = useRegistry(studioCommands);
  const commands = useMemo<Command[]>(() => (enabled ? visibleEntries(registered, isFlagOn) : []).map((command) => ({
    id: `${PREFIX}${command.id}`,
    label: command.title,
    group: "Actions",
    ...(command.shortcut ? { shortcut: command.shortcut } : {}),
    keywords: [command.group, ...(command.keywords ?? [])],
    execute: () => command.run(),
  })), [enabled, isFlagOn, registered]);
  useEffect(() => {
    if (commands.length === 0) return;
    const { register, unregister } = useCommandStore.getState();
    register(commands);
    return () => unregister(commands.map((command) => command.id));
  }, [commands]);
}
