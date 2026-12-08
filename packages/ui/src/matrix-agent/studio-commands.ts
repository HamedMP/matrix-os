import { Mic, PanelRight, Rabbit } from "lucide-react";
import type { StudioCommand } from "../studio/registry/registries.js";
import { matrixAgentStore } from "./matrix-agent-store.js";
import { getActiveTalkController } from "../voice/use-talk-host.js";

export const STUDIO_VOICE_FLAG = "studio_v2_voice";

/** ⌘K entries for the Matrix agent and talk (quality bar §5: every action is in ⌘K). */
export function matrixAgentStudioCommands(platform: "mac" | "other"): StudioCommand[] {
  const mac = platform === "mac";
  return [
    { id: "ws14.matrix-agent.open", title: "Open Matrix agent", group: "Matrix", shortcut: mac ? "⌘J" : "Ctrl+J", icon: Rabbit, keywords: ["rabbit", "agent", "ask"], flag: STUDIO_VOICE_FLAG, run: () => matrixAgentStore.toggle() },
    { id: "ws14.matrix-agent.dock", title: "Dock Matrix agent in the side panel", group: "Matrix", shortcut: mac ? "⌘⌥J" : "Ctrl+Alt+J", icon: PanelRight, flag: STUDIO_VOICE_FLAG, run: () => matrixAgentStore.open({ surface: "panel" }) },
    {
      id: "ws14.voice.talk", title: "Talk to Matrix", group: "Matrix", shortcut: mac ? "⌘⇧Space" : "Ctrl+Shift+Space", icon: Mic, keywords: ["voice", "her", "speak"], flag: STUDIO_VOICE_FLAG,
      run: () => {
        const talk = getActiveTalkController();
        if (talk) void (talk.isActive() ? talk.stop() : talk.start("hands_free"));
      },
    },
  ];
}
