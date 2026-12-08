import { createElement } from "react";
import { registerRabbitsStudio } from "@matrix-os/ui/rabbits";
import type { StudioHost } from "@matrix-os/ui/studio";
import RabbitsTab from "./RabbitsTab";

/** Electron Studio registrations for WS-6 (called once from features/studio-registrations.ts). */
export function registerRabbitsDesktopStudio(host: StudioHost): () => void {
  return registerRabbitsStudio(host, { gallery: () => createElement(RabbitsTab) });
}
