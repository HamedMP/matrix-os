import { createElement } from "react";
import { registerTabSurface, tabSurfaces } from "@matrix-os/ui/studio";
import { RABBITS_BUILTIN_PATH, RABBITS_FLAG } from "@matrix-os/ui/rabbits";
import { ShellRabbitsTab } from "./RabbitsTab";

// Web Studio registrations for WS-6 (imported once from components/studio/studio-registrations.ts).
// Windows on Web Desktop/Canvas go through WS-9's registry (rabbits-builtin.tsx); this is the Studio tab surface.
const SURFACE_ID = "builtin:__rabbits__";
if (!tabSurfaces.get(SURFACE_ID)) {
  registerTabSurface({ id: SURFACE_ID, kind: "builtin", path: RABBITS_BUILTIN_PATH, flag: RABBITS_FLAG, component: () => createElement(ShellRabbitsTab, {}) });
}
