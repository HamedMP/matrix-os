import { ServerCog } from "lucide-react";
import { registerSettingsPage, settingsPages } from "../settings/registry.js";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { ADD_COMPUTER_BUILTIN_PATH, ADD_COMPUTER_TITLE, COMPUTE_NODES_FLAG, addComputerTabRef } from "./default-client.js";
import { AddComputerSettingsPage, AddComputerSurface } from "./surfaces.js";

/**
 * Registers "Add a computer" (spec 2798 §7.2): the `__add-computer__` tab surface, ⌘K and a Settings page next to
 * Computers. Not a New… entry: Figma L7.1's New… menu has none (t1jb); the Computers sidebar `+` opens Computers.
 * Idempotent; returns an undo.
 */
export function registerComputeOnboardingStudio(host: StudioHost): () => void {
  const undo: Array<() => void> = [];
  const open = () => host.openTab(addComputerTabRef(), { title: ADD_COMPUTER_TITLE });
  if (!tabSurfaces.get(`builtin:${ADD_COMPUTER_BUILTIN_PATH}`)) {
    undo.push(registerTabSurface({ id: `builtin:${ADD_COMPUTER_BUILTIN_PATH}`, kind: "builtin", path: ADD_COMPUTER_BUILTIN_PATH, title: ADD_COMPUTER_TITLE, icon: ServerCog, flag: COMPUTE_NODES_FLAG, component: AddComputerSurface }));
  }
  if (!studioCommands.get("compute.add")) {
    undo.push(registerStudioCommand({ id: "compute.add", title: ADD_COMPUTER_TITLE, group: "Computers", icon: ServerCog, flag: COMPUTE_NODES_FLAG, keywords: ["pair", "join", "node", "ssh", "tailscale"], run: open }));
  }
  if (!settingsPages.get("add-computer")) {
    undo.push(registerSettingsPage({ id: "add-computer", group: "workspace", order: 2, label: ADD_COMPUTER_TITLE, icon: ServerCog, flag: COMPUTE_NODES_FLAG, keywords: ["pair", "node", "compute"], load: async () => AddComputerSettingsPage }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}
