import { studioKeyboardDefinition, type StudioKeyboardHost } from "../model/keyboard-commands.js";
import { useEffect, useEffectEvent } from "react";
import { PanelRight } from "lucide-react";
import { studioChordAction, studioCommandForEvent, studioRegisteredKeyboardAction, studioKeyboardModalOpen, type StudioChordAction } from "../model/shortcuts.js";
import { isMacPlatform } from "../primitives/primitive-model.js";
import { useRegistry } from "../registry/create-registry.js";
import { registerStudioCommand, studioCommands } from "../registry/registries.js";

type Run = () => void;

export interface StudioChordHandlers {
  host?: StudioKeyboardHost;
  deferToNativeCatalog?: boolean;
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
    if (event.defaultPrevented || event.isComposing || handlers.host && studioKeyboardModalOpen()) return;
    const mac = isMacPlatform();
    const available = handlers.boundElsewhere ? registered.filter((command) => !handlers.boundElsewhere!(command.id)) : registered;
    const keyboard = handlers.host && studioRegisteredKeyboardAction(event, available, handlers.host, handlers.isFlagOn, mac, handlers.deferToNativeCatalog);
    if (keyboard) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) keyboard.command.run(keyboard.argument);
      return;
    }
    const chord = studioChordAction(event, mac);
    const run: Run | null | undefined = chord?.type === "palette" ? handlers.palette
      : chord?.type === "sidebar" ? handlers.sidebar
      : chord?.type === "right-panel" ? handlers.rightPanel
      : chord?.type === "view" ? () => handlers.view(chord.view)
      : chord?.type === "tab" ? handlers.tab?.(chord.index)
      : studioCommandForEvent(event, available.filter((command) => !handlers.host || !studioKeyboardDefinition(command.id)), handlers.isFlagOn, mac)?.run;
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
