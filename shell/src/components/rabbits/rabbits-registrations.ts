import { createElement } from "react";
import { registerRabbitsStudio } from "@matrix-os/ui/rabbits";
import type { StudioHost } from "@matrix-os/ui/studio";
import { ShellRabbitsTab } from "./RabbitsTab";

/**
 * Web Studio registrations for WS-6 (called once from components/studio/studio-registrations.ts).
 * Windows on Web Desktop/Canvas go through WS-9's registry (rabbits-builtin.tsx); this is the Studio tab.
 */
export function registerRabbitsWebStudio(host: StudioHost): () => void {
  return registerRabbitsStudio(host, { gallery: () => createElement(ShellRabbitsTab, {}) });
}
