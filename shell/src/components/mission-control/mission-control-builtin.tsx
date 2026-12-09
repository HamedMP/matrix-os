"use client";

import { MISSION_CONTROL_BUILTIN_PATH, MISSION_CONTROL_FLAG, MISSION_CONTROL_TITLE, MissionControlSurface } from "@matrix-os/ui/mission-control";
import "@matrix-os/ui/mission-control.css";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { SectionWindow } from "@/components/studio-sections/SectionWindow";

/** The `__mission-control__` Board window in Web Desktop and Web Canvas (Figma 85.1). */
export function MissionControlWindow() {
  return <SectionWindow flag={MISSION_CONTROL_FLAG} title={MISSION_CONTROL_TITLE}><MissionControlSurface /></SectionWindow>;
}

registerBuiltinSurface(MISSION_CONTROL_BUILTIN_PATH, MissionControlWindow);
