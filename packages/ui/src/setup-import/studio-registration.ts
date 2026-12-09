import { Download } from "lucide-react";
import { registerSettingsPage, settingsPages } from "../settings/registry.js";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { SETUP_IMPORT_BUILTIN_PATH, SETUP_IMPORT_FLAG, SETUP_IMPORT_TITLE, setupImportTabRef } from "./default-client.js";
import { BringYourSetupSettingsPage, BringYourSetupSurface } from "./surfaces.js";

/**
 * Registers "Bring your setup" (spec 2798 §9): the `__setup-import__` tab surface, ⌘K and the Settings page.
 * Idempotent; returns an undo. swarm-stub: WS-3's first run opens the same surface after a computer connects.
 */
export function registerSetupImportStudio(host: StudioHost): () => void {
  const undo: Array<() => void> = [];
  if (!tabSurfaces.get(`builtin:${SETUP_IMPORT_BUILTIN_PATH}`)) {
    undo.push(registerTabSurface({ id: `builtin:${SETUP_IMPORT_BUILTIN_PATH}`, kind: "builtin", path: SETUP_IMPORT_BUILTIN_PATH, title: SETUP_IMPORT_TITLE, icon: Download, flag: SETUP_IMPORT_FLAG, component: BringYourSetupSurface }));
  }
  if (!studioCommands.get("setup-import.open")) {
    undo.push(registerStudioCommand({
      id: "setup-import.open", title: SETUP_IMPORT_TITLE, group: "Computers", icon: Download, flag: SETUP_IMPORT_FLAG,
      keywords: ["import", "migrate", "claude code", "codex", "cursor", "herdr"], run: () => host.openTab(setupImportTabRef(), { title: SETUP_IMPORT_TITLE }),
    }));
  }
  if (!settingsPages.get("bring-your-setup")) {
    undo.push(registerSettingsPage({ id: "bring-your-setup", group: "workspace", order: 3, label: SETUP_IMPORT_TITLE, icon: Download, flag: SETUP_IMPORT_FLAG, keywords: ["import", "migrate", "tools"], load: async () => BringYourSetupSettingsPage }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}
