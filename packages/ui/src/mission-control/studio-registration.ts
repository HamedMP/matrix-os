import { LayoutList, ShieldCheck } from "lucide-react";
import { registerSettingsPage, settingsPages } from "../settings/registry.js";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { MISSION_CONTROL_BUILTIN_PATH, MISSION_CONTROL_FLAG, MISSION_CONTROL_TITLE, missionControlTabRef } from "./default-client.js";
import { MissionControlSurface, PermissionRulesSettingsPage } from "./surfaces.js";

/**
 * Registers mission control with Studio: the `__mission-control__` Board surface (85.1-85.18),
 * "Open Board" in ⌘K, and Settings › Permission rules (85.9). Idempotent; returns an undo.
 */
export function registerMissionControlStudio(host: StudioHost): () => void {
  const undo: Array<() => void> = [];
  if (!tabSurfaces.get(`builtin:${MISSION_CONTROL_BUILTIN_PATH}`)) {
    undo.push(registerTabSurface({ id: `builtin:${MISSION_CONTROL_BUILTIN_PATH}`, kind: "builtin", path: MISSION_CONTROL_BUILTIN_PATH, title: MISSION_CONTROL_TITLE, icon: LayoutList, flag: MISSION_CONTROL_FLAG, component: MissionControlSurface }));
  }
  if (!studioCommands.get("agents.board.open")) {
    undo.push(registerStudioCommand({
      id: "agents.board.open", title: "Open Board", group: "Agents", icon: LayoutList, flag: MISSION_CONTROL_FLAG,
      keywords: ["mission control", "goals", "fleet", "swarm", "program"], run: () => host.openTab(missionControlTabRef(), { title: MISSION_CONTROL_TITLE }),
    }));
  }
  if (!settingsPages.get("permission-rules")) {
    undo.push(registerSettingsPage({
      id: "permission-rules", group: "ai", order: 30, label: "Permission rules", icon: ShieldCheck, flag: MISSION_CONTROL_FLAG,
      keywords: ["always allow", "hard deny", "approvals", "audit"], load: async () => PermissionRulesSettingsPage,
    }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}
