"use client";

import { useState } from "react";
import { TalkBar, useTalkHost, useTalkShortcut } from "@matrix-os/ui/voice";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { createShellVoiceTransport } from "./shell-voice-transport";

/** Talk mode for Web Desktop and Web Canvas: the controller, ⌘⇧Space and the talk bar. */
export function ShellTalkLayer({ surface }: { surface: "web_desktop" | "web_canvas" }) {
  const [transport] = useState(createShellVoiceTransport);
  const controller = useTalkHost({ transport, surface });
  useTalkShortcut(controller);
  return <TalkBar controller={controller} zIndex={SHELL_Z_INDEX.matrixAgent} />;
}
