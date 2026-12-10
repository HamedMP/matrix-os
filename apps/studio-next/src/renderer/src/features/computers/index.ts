import { Plus, Server, Settings2 } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { StudioSidebar } from "@/features/studio/Sidebar";
import { AddComputerSurface } from "./AddComputer";
import { ComputerTabSurface } from "./ComputerTab";
import { ComputersHome } from "./Home";
import { ComputersSettingsSurface } from "./ComputersSettings";
import "./labels";
import { openAddComputer, openComputerSettings, openSshDialog, SURFACE } from "./open";

/**
 * Computers (core journeys #3 and #4): the Computers page (3f.2), a computer in its own tab (3b.17),
 * Settings · Computers (3g.8 / 87.3), Add a computer with matrix-node pairing (87.1-87.4) and the
 * SSH add/check/error flow (3a.2-3a.5). No rail entry: the status bar's "N computers" opens it.
 */
export default defineFeature({
  id: "computers",
  // The Studio tree stays beside the Computers page, as Figma 3f.2 draws it.
  sidebar: StudioSidebar,
  home: ComputersHome,
  // Figma 3f.2 `3046:9018`: the page fills the main card, no tab bar above "Computers".
  takeover: true,
  surfaces: {
    [SURFACE.computer]: { icon: Server, component: ComputerTabSurface },
    [SURFACE.add]: { icon: Plus, component: AddComputerSurface },
    [SURFACE.settings]: { icon: Settings2, component: ComputersSettingsSurface },
  },
  commands: [
    { id: "computers.add", title: "Add a computer", group: "Computers", run: () => openAddComputer() },
    { id: "computers.manage", title: "Manage computers", group: "Computers", run: (ctx) => ctx.setRail("computers") },
    { id: "computers.settings", title: "Settings · Computers", group: "Computers", run: () => openComputerSettings() },
    { id: "computers.ssh.add", title: "Add an SSH server", group: "Computers", run: () => openSshDialog() },
    { id: "computers.pair", title: "Approve a pairing code", group: "Computers", run: () => openAddComputer("pair") },
  ],
  newTab: [{ id: "computers.add", label: "Add a computer…", icon: Plus, order: 90, run: () => openAddComputer() }],
});
