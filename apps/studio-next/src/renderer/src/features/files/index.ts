import { FolderOpen } from "lucide-react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useComputerFilter } from "@/shell/computer-filter";
import { FilesSurface } from "./FilesSurface";
import { openFilesTab } from "./open";

/**
 * Files (Figma 70, 36.1), Browser (71, 37.1) and the Office homes (73, H.1/H.2) as Studio tabs.
 * Opened from the "+" picker, the palette and other features (`files.open`, `browser.new`, `docs.open`, `sheets.open`).
 */
const defaultComputer = (ctx: ShellContext) =>
  useComputerFilter.getState().slot ?? ctx.computers.find((computer) => computer.health === "online")?.slot ?? "primary";

// Dev builds only: `?open=files` opens a tab on load, for captures and deep links.
if (import.meta.env.DEV && typeof location !== "undefined") {
  const open = new URLSearchParams(location.search).get("open");
  if (open === "files") queueMicrotask(() => openFilesTab("primary"));
}

export default defineFeature({
  id: "files",
  surfaces: {
    files: { icon: FolderOpen, component: FilesSurface },
  },
  commands: [
    { id: "files.open", title: "Open Files", keys: "mod+shift+e", group: "Files", run: (ctx) => { openFilesTab(defaultComputer(ctx)); } },
  ],
  newTab: [
    { id: "files.new-tab", label: "Files", icon: FolderOpen, order: 30, hint: "⇧⌘E", run: (_ctx, computer) => { openFilesTab(computer); } },
  ],
});
