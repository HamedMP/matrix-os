import { useEffect } from "react";
import { useClient } from "@/platform/client";
import { IS_MAC, matchesKeys } from "@/platform/keys";
import { shellContext } from "@/platform/shell-context";
import { selectActiveTab, useWorkspace } from "@/platform/workspace";
import { closePane, isTerminalTab, layoutOf, splitPane } from "./actions";
import { TERMINAL_KEYS } from "./keymap";

/**
 * ⌘W on a terminal tab closes only the focused pane (spec 2706): it ends that pane's
 * terminal, asking first while a program runs, and the last pane closes the tab. The shell
 * binds ⌘W to "close tab", so this listens first (capture) and takes the key on terminal tabs.
 */
export function TerminalKeys() {
  const client = useClient();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      // Off macOS the contract's split-down chord (Ctrl+Shift+E) is also Files' "open"; on a terminal tab it splits.
      if (!IS_MAC && matchesKeys(event, TERMINAL_KEYS.splitDown, IS_MAC)) {
        const tab = selectActiveTab(useWorkspace.getState());
        if (!isTerminalTab(tab) || !layoutOf(tab)) return;
        event.preventDefault();
        event.stopPropagation();
        void splitPane(shellContext(client), tab.id, "down");
        return;
      }
      if (!matchesKeys(event, TERMINAL_KEYS.closePane, IS_MAC)) return;
      if (document.querySelector("[aria-modal=true]")) return;
      // Off macOS Ctrl+W inside a terminal is readline's "delete word": leave it to the program.
      if (!IS_MAC && event.target instanceof Element && event.target.closest(".xterm")) return;
      const tab = selectActiveTab(useWorkspace.getState());
      if (!isTerminalTab(tab) || !layoutOf(tab)) return;
      event.preventDefault();
      event.stopPropagation();
      void closePane(shellContext(client), tab.id);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [client]);
  return null;
}
