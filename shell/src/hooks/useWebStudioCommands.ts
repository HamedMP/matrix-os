"use client";

import { useEffect, useMemo } from "react";
import { studioCommands, useRegistry, visibleEntries } from "@matrix-os/ui/studio";
import { useCommandStore, type Command } from "@/stores/commands";

const PREFIX = "studio:";

/** The flag-visible Studio registry is available only during an explicit Studio visit. */
export function useWebStudioCommands({ available, isFlagOn }: {
  available: boolean;
  isFlagOn: (flag: string) => boolean;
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

}
