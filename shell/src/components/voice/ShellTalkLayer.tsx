"use client";

import { useState } from "react";
import { TalkBar, useActiveTalkController, useTalkHost, useTalkPreferences, useTalkShortcut } from "@matrix-os/ui/voice";
import { createFetchVoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { getGatewayUrl } from "@/lib/gateway";
import { subscribeToAppFrameTalkKeys } from "@/lib/app-frame-talk-keys";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { capturePostHogEvent } from "@/lib/posthog-client";
import { createShellVoiceTransport } from "./shell-voice-transport";

type WebSurface = "web_desktop" | "web_canvas" | "web_mobile";

/**
 * Talk for Web Desktop, Web Canvas and Web Mobile: one controller, ⌘⇧Space and the talk bar.
 * Mounted once above the Desktop/Mobile layout switch, so a resize or rotation keeps the
 * conversation; `surface` is read at each session start.
 */
export function ShellTalkLayer({ surface }: { surface: WebSurface | (() => WebSurface) }) {
  const [transport] = useState(createShellVoiceTransport);
  const [preferencesClient] = useState(() => createFetchVoicePreferencesClient({ baseUrl: getGatewayUrl() }));
  const saved = useTalkPreferences(preferencesClient);
  const controller = useTalkHost({ transport, surface, defaults: saved.defaults, track: capturePostHogEvent });
  // Bound only while the computer offers talk (the active controller), like the mic buttons.
  useTalkShortcut(useActiveTalkController(), true, subscribeToAppFrameTalkKeys);
  return <TalkBar controller={controller} zIndex={SHELL_Z_INDEX.matrixAgent} captions={saved.preferences.voice.captions}
    interruptBySpeaking={saved.preferences.talk.interruptBySpeaking} onPersonaChange={saved.setPersona} voiceNotice={saved.voiceNotice} />;
}
