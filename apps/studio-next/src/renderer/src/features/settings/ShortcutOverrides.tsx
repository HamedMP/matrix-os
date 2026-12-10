import { useEffect } from "react";
import { useClient } from "@/platform/client";
import { IS_MAC, matchesKeys } from "@/platform/keys";
import { shellContext } from "@/platform/shell-context";
import { allCommands, runCommand } from "@/shell/commands";
import { useLocalPrefs } from "./data/local-prefs";
import { useOwnerPrefs } from "./data/owner-prefs";
import { effectiveKeys } from "./data/shortcuts";

/** True while the Shortcuts page records a new binding: keys go to the recorder only. */
export const recording = { active: false };

/**
 * Applies the person's own bindings (3g.11) on top of the shell's. A rebound command runs on its new
 * keys (window capture, before anything else); its old keys stop reaching the shell's binder
 * (document bubble, after the focused element had them), so terminals and fields still get them.
 * Mounted once as a Settings overlay; renders nothing.
 */
export function ShortcutOverrides() {
  const client = useClient();
  const overrides = useLocalPrefs((state) => state.shortcuts);
  useOwnerPrefs("keybindings");

  useEffect(() => {
    const ids = Object.keys(overrides);
    if (ids.length === 0) return;
    const commands = allCommands();
    const rebound = commands.filter((command) => Object.hasOwn(overrides, command.id) && effectiveKeys(command, overrides));
    const freed = commands.filter((command) => Object.hasOwn(overrides, command.id) && command.keys).map((command) => command.keys!);
    const modalOpen = () => Boolean(document.querySelector("[aria-modal=true]"));

    const onCapture = (event: KeyboardEvent) => {
      if (recording.active || event.defaultPrevented || event.isComposing || modalOpen()) return;
      const command = rebound.find((candidate) => matchesKeys(event, overrides[candidate.id]!, IS_MAC));
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      runCommand(command, shellContext(client));
    };
    const onBubble = (event: KeyboardEvent) => {
      if (recording.active) return;
      const stillBound = commands.some((command) => !Object.hasOwn(overrides, command.id) && command.keys && matchesKeys(event, command.keys, IS_MAC));
      if (!stillBound && freed.some((keys) => matchesKeys(event, keys, IS_MAC))) event.stopPropagation();
    };
    window.addEventListener("keydown", onCapture, true);
    document.addEventListener("keydown", onBubble);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      document.removeEventListener("keydown", onBubble);
    };
  }, [client, overrides]);

  return null;
}
