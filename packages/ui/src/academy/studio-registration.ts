import type { ComponentType } from "react";
import { GraduationCap } from "lucide-react";
import { registerSettingsPage, settingsPages } from "../settings/registry.js";
import { railItems, registerRailItem, registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { ACADEMY_BUILTIN_PATH, ACADEMY_FLAG, ACADEMY_TITLE, academyTabRef, setAcademyHost } from "./default-client.js";
import { AcademySettingsPage } from "./surfaces.js";

/**
 * Registers Matrix Academy with Studio (spec 2796 §15): the Academy rail item (after Brain), the
 * `__academy__` tab surface, "Open Academy" in ⌘K and Settings › Academy. The host supplies the surface
 * so it can pass its teams flag. Idempotent; returns an undo.
 */
export function registerAcademyStudio(host: StudioHost, surface: ComponentType<TabSurfaceProps>): () => void {
  const undo: Array<() => void> = [];
  setAcademyHost(host);
  undo.push(() => setAcademyHost(null));
  const open = () => host.openTab(academyTabRef(), { title: ACADEMY_TITLE });
  if (!railItems.get("academy")) undo.push(registerRailItem({ id: "academy", label: ACADEMY_TITLE, icon: GraduationCap, flag: ACADEMY_FLAG, onSelect: open }));
  if (!tabSurfaces.get(`builtin:${ACADEMY_BUILTIN_PATH}`)) {
    undo.push(registerTabSurface({
      id: `builtin:${ACADEMY_BUILTIN_PATH}`, kind: "builtin", path: ACADEMY_BUILTIN_PATH, title: ACADEMY_TITLE,
      icon: GraduationCap, railId: "academy", page: true, flag: ACADEMY_FLAG, component: surface,
    }));
  }
  if (!studioCommands.get("academy.open")) {
    undo.push(registerStudioCommand({ id: "academy.open", title: "Open Academy", group: "Academy", icon: GraduationCap, flag: ACADEMY_FLAG, keywords: ["learn", "lessons", "tracks", "skills", "education"], run: open }));
  }
  if (!settingsPages.get("academy")) {
    undo.push(registerSettingsPage({ id: "academy", group: "ai", order: 50, label: ACADEMY_TITLE, icon: GraduationCap, flag: ACADEMY_FLAG, keywords: ["tutor", "learning", "privacy"], load: async () => AcademySettingsPage }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}
