import { useEffect, useEffectEvent } from "react";
import { AlertCircle } from "lucide-react";
import { nextNeedingYou, type NeedingYouRow } from "../model/next-needing-you.js";
import { registerStudioCommand, studioCommands } from "../registry/registries.js";

/** ⌘⇧A, Figma 3b.12 Attention (⌘⇧J is the catalog's New agent thread); Ctrl+Alt+Shift+A off macOS (Herdr form). */
export const NEXT_NEEDING_YOU_SHORTCUT = "Mod+Shift+A";

/** What the command says when nothing is waiting (ui-review: never a silent no-op). */
export const NOTHING_NEEDS_YOU_MESSAGE = "Nothing needs you right now.";

/**
 * "Next item that needs you" (Hamed's UX research; fid-shell's nextNeedingYou): one registered command per host, so ⌘K,
 * the shortcut sheet and its key share it. It opens the next waiting row after `currentKey` in sidebar order, wrapping,
 * through the host's own `onOpen` (the same as a row click). When no row is waiting it hands `onNothing` the message
 * for the host's toast. Reads the latest rows.
 */
export function useNextNeedingYouCommand<Row extends NeedingYouRow>(
  rows: readonly Row[], currentKey: string | null, onOpen: (row: Row) => void, onNothing?: (message: string) => void,
): void {
  const openNext = useEffectEvent(() => {
    const next = nextNeedingYou(rows, currentKey);
    if (next) onOpen(next);
    else onNothing?.(NOTHING_NEEDS_YOU_MESSAGE);
  });
  useEffect(() => (studioCommands.get("studio.next-needing-you") ? undefined : registerStudioCommand({
    id: "studio.next-needing-you", title: "Next item that needs you", group: "Attention", icon: AlertCircle,
    shortcut: NEXT_NEEDING_YOU_SHORTCUT, keywords: ["inbox", "needs you", "attention", "waiting", "failed"], run: () => openNext(),
  })), []);
}
