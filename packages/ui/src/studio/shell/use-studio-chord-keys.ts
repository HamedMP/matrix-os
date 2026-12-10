import { useEffect, useEffectEvent } from "react";
import { PanelRight } from "lucide-react";
import { studioChordAction, studioCommandForEvent, type StudioChordAction } from "../model/shortcuts.js";
import { isMacPlatform } from "../primitives/primitive-model.js";
import { useRegistry } from "../registry/create-registry.js";
import { registerStudioCommand, studioCommands } from "../registry/registries.js";

type Run = () => void;

export interface StudioChordHandlers {
  /** Omit when the host binds the palette elsewhere (Electron: the menu's catalog key). */
  palette?: Run;
  sidebar: Run;
  rightPanel: Run;
  view: (view: Extract<StudioChordAction, { type: "view" }>["view"]) => void;
  /** The activation for tab `index` (9 = the last), or null when there is no such tab so the key passes on. */
  tab?: (index: number) => Run | null;
  isFlagOn: (flag: string) => boolean;
  /** Registered commands this host already binds elsewhere (Electron: its shortcut catalog's ids), so none runs twice. */
  boundElsewhere?: (commandId: string) => boolean;
}

/**
 * Studio's chords and every registered command's key, read in the capture phase so they win over a focused terminal
 * (t14m, as in Herdr). A handled key is stopped there and never reaches the terminal; every other key is untouched.
 */
export function useStudioChordKeys(handlers: StudioChordHandlers): void {
  const registered = useRegistry(studioCommands);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector('[data-shortcut-recording="true"]')) return;
    const mac = isMacPlatform();
    const chord = studioChordAction(event, mac);
    const run: Run | null | undefined = chord?.type === "palette" ? handlers.palette
      : chord?.type === "sidebar" ? handlers.sidebar
      : chord?.type === "right-panel" ? handlers.rightPanel
      : chord?.type === "view" ? () => handlers.view(chord.view)
      : chord?.type === "tab" ? handlers.tab?.(chord.index)
      : studioCommandForEvent(event, handlers.boundElsewhere ? registered.filter((command) => !handlers.boundElsewhere!(command.id)) : registered, handlers.isFlagOn, mac)?.run;
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    // A held key acts once.
    if (!event.repeat) run();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  // The palette's "Toggle right panel" runs the same toggle as its key (WS-9 on QA 74ef1ae420: it did nothing on Web).
  // It shares the core entry's id, so the sheet lists the key once; the chord above handles the key itself.
  const toggleRightPanel = useEffectEvent(() => handlers.rightPanel());
  useEffect(() => (studioCommands.get("studio.right-panel") ? undefined : registerStudioCommand({
    id: "studio.right-panel", title: "Toggle right panel", group: "General", shortcut: "Mod+Alt+B", icon: PanelRight,
    keywords: ["panel", "files", "changes", "inspector"], run: () => toggleRightPanel(),
  })), []);
}
