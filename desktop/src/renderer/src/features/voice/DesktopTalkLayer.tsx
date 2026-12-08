import { useEffect, useMemo, useRef } from "react";
import { getActiveTalkController, TalkBar, talkStore, useTalkHost, useTalkPreferences, type VoiceTransport } from "@matrix-os/ui/voice";
import type { VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { createDesktopVoicePreferencesClient } from "./desktop-voice-preferences-client";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { OWNED_SHORTCUT_EVENT } from "../mission-control/shortcuts";
import { createDesktopVoiceTransport } from "./desktop-voice-transport";
import { announcedTalkAction } from "./announced-talk";
import { desktopVoiceEvent } from "../../../../shared/desktop-analytics";
import { trackDesktopEvent } from "../../lib/desktop-analytics";

/** Voice product events through the Desktop analytics allowlist (dropped unless allowlisted). */
function trackVoiceEvent(event: string, properties: Record<string, unknown>): void {
  const detail = desktopVoiceEvent(event, properties);
  if (detail) trackDesktopEvent(detail);
}

/** Talk mode for Electron Desktop, keyed to the connected computer. */
export default function DesktopTalkLayer() {
  const api = useConnection((state) => state.api);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const transport = useMemo(() => (api ? createDesktopVoiceTransport({ api, platformHost, runtimeSlot }) : null), [api, platformHost, runtimeSlot]);
  const authGeneration = useConnection((state) => state.authGeneration);
  const preferences = useMemo(() => (api ? createDesktopVoicePreferencesClient(api, { authGeneration, runtimeSlot }) : null), [api, authGeneration, runtimeSlot]);
  if (!transport || !preferences) return null;
  return <TalkLayer key={`${platformHost}:${runtimeSlot}`} transport={transport} preferencesClient={preferences} />;
}

function TalkLayer({ transport, preferencesClient }: { transport: VoiceTransport; preferencesClient: VoicePreferencesClient }) {
  const saved = useTalkPreferences(preferencesClient);
  const controller = useTalkHost({ transport, surface: "electron_desktop", defaults: saved.defaults, track: trackVoiceEvent });
  // No fixed ⌘⇧Space listener here: main matches the owner's (re)bound key and announces voice.talk.
  const holdingTurn = useRef(false);
  useEffect(() => {
    // Main takes ⌘⇧Space before the page: it announces the press and, for a hold, the release
    // (also on focus loss). Hold to talk, release to send; hands-free taps behave as everywhere else.
    const release = () => { holdingTurn.current = false; controller.release(); };
    const onShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: unknown; phase?: unknown }>).detail;
      if (detail?.id !== "voice.talk") return;
      // Only while this computer offers talk (the active controller), like the mic buttons.
      if (getActiveTalkController() !== controller) return;
      const action = announcedTalkAction(talkStore.getState(), holdingTurn.current, detail.phase === "up" ? "up" : "down");
      if (action === "ignore") return;
      if (action === "release") { release(); return; }
      holdingTurn.current = true;
      void controller.press();
    };
    // A hold never outlives the window's focus, even if main's release is lost.
    const onBlur = () => { if (holdingTurn.current) release(); };
    window.addEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener(OWNED_SHORTCUT_EVENT, onShortcut);
      window.removeEventListener("blur", onBlur);
    };
  }, [controller]);
  return <TalkBar controller={controller} zIndex={DESKTOP_Z_INDEX.matrixAgent} captions={saved.preferences.voice.captions}
    interruptBySpeaking={saved.preferences.talk.interruptBySpeaking} onPersonaChange={saved.setPersona} voiceNotice={saved.voiceNotice} />;
}
