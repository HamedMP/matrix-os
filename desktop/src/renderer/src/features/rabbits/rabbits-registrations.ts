import { createElement } from "react";
import { registerTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import { RABBITS_BUILTIN_PATH, RABBITS_FLAG } from "@matrix-os/ui/rabbits";
import RabbitsTab from "./RabbitsTab";

// Electron Studio registrations for WS-6 (imported once from features/studio-registrations.ts).
// Rail, sidebar pane and commands follow via registerRabbitsStudio(host) when WS-3's StudioHost lands (D13).
const SURFACE_ID = "builtin:__rabbits__";
if (!tabSurfaces.get(SURFACE_ID)) {
  registerTabSurface({ id: SURFACE_ID, kind: "builtin", path: RABBITS_BUILTIN_PATH, flag: RABBITS_FLAG, component: () => createElement(RabbitsTab) });
}
