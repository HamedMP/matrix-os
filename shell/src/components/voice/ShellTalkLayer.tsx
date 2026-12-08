"use client";

import { useState } from "react";
import { TalkBar, useTalkHost, useTalkPreferences, useTalkShortcut } from "@matrix-os/ui/voice";
import { createFetchVoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { getGatewayUrl } from "@/lib/gateway";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { capturePostHogEvent } from "@/lib/posthog-client";
import { createShellVoiceTransport } from "./shell-voice-transport";

/** Talk mode for Web Desktop and Web Canvas: the controller, ⌘⇧Space and the talk bar. */
export function ShellTalkLayer({ surface }: { surface: "web_desktop" | "web_canvas" | "web_mobile" }) {
  const [transport] = useState(createShellVoiceTransport);
  const [preferencesClient] = useState(() => createFetchVoicePreferencesClient({ baseUrl: getGatewayUrl() }));
  const saved = useTalkPreferences(preferencesClient);
  const controller = useTalkHost({ transport, surface, defaults: saved.defaults, track: capturePostHogEvent });
  useTalkShortcut(controller);
  return <TalkBar controller={controller} zIndex={SHELL_Z_INDEX.matrixAgent} captions={saved.preferences.voice.captions}
    interruptBySpeaking={saved.preferences.talk.interruptBySpeaking} onPersonaChange={saved.setPersona} voiceNotice={saved.voiceNotice} />;
}
