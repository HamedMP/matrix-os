import { useEffect, useEffectEvent } from "react";
import { registerStudioCommand } from "../studio/registry/registries.js";

/** Register New chat for the palette and the host's keyboard model. */
export function useNewChatCommand(shortcut: string | undefined, openDraft: () => void): string | undefined {
  const open = useEffectEvent(openDraft);
  useEffect(() => registerStudioCommand({
    id: "tabs.new-chat", title: "New chat", group: "Tabs", shortcut, run: () => open(),
  }), [shortcut]);
  return shortcut;
}
