import { Calendar, FileText, FolderOpen, Globe, LayoutGrid, Mail } from "lucide-react";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useComputerFilter } from "@/shell/computer-filter";
import { AppFrame } from "./AppFrame";
import { BrowserSurface } from "./BrowserSurface";
import { FilesPanel } from "./FilesPanel";
import { FilesSurface } from "./FilesSurface";
import { OfficeHomeSurface } from "./OfficeHome";
import { openAppTab, openBrowserTab, openFilesTab, type EmbeddedApp } from "./open";

/**
 * Files (Figma 70, 36.1), Browser (71, 37.1) and the Office homes (73, H.1/H.2) as Studio tabs.
 * Opened from the "+" picker, the palette and other features by command id:
 * `files.open`, `browser.new`, `docs.open`, `sheets.open`, `calendar.open`, `mail.open`.
 */
const defaultComputer = (ctx: ShellContext) =>
  useComputerFilter.getState().slot ?? ctx.computers.find((computer) => computer.health === "online")?.slot ?? "primary";

// Dev builds only: `?open=files|browser|docs|sheets` opens a tab on load (captures, deep links).
// Fixed ids, so a hot reload of this module re-activates the tab instead of adding another.
if (import.meta.env.DEV && typeof location !== "undefined") {
  const open = new URLSearchParams(location.search).get("open");
  const url = new URLSearchParams(location.search).get("url") ?? "";
  queueMicrotask(() => {
    if (open === "files") openFilesTab("primary", "folder:", "dev-open-files");
    else if (open === "browser") openBrowserTab("primary", /^https?:\/\//.test(url) ? url : "", "New tab", "dev-open-browser");
    else if (open === "docs" || open === "sheets") openAppTab(open, "primary");
  });
}

const app = (id: EmbeddedApp, title: string) => ({
  id: `${id}.open`, title, group: "Apps", run: (ctx: ShellContext) => { openAppTab(id, defaultComputer(ctx)); },
});

export default defineFeature({
  id: "files",
  surfaces: {
    files: { icon: FolderOpen, component: FilesSurface },
    browser: { icon: Globe, component: BrowserSurface },
    "office-home": { icon: FileText, component: OfficeHomeSurface },
    app: { icon: LayoutGrid, component: AppFrame },
  },
  rightPanels: [{ id: "files", title: "Files", component: FilesPanel }],
  commands: [
    { id: "files.panel", title: "Show files panel", group: "Files", run: (ctx) => { ctx.toggleRightPanel("files"); } },
    { id: "files.open", title: "Open Files", keys: "mod+shift+e", group: "Files", run: (ctx) => { openFilesTab(defaultComputer(ctx)); } },
    { id: "browser.new", title: "New browser tab", keys: "mod+shift+b", group: "Browser", run: (ctx) => { openBrowserTab(defaultComputer(ctx)); } },
    app("docs", "Open Docs"),
    app("sheets", "Open Sheets"),
    app("calendar", "Open Calendar"),
    app("mail", "Open Mail"),
  ],
  newTab: [
    { id: "files.new-tab", label: "Files", icon: FolderOpen, order: 30, hint: formatKeys("mod+shift+e", IS_MAC), run: (_ctx, computer) => { openFilesTab(computer); } },
    { id: "browser.new-tab", label: "Browser", icon: Globe, order: 40, hint: formatKeys("mod+shift+b", IS_MAC), run: (_ctx, computer) => { openBrowserTab(computer); } },
    { id: "docs.new-tab", label: "Docs", icon: FileText, order: 50, run: (_ctx, computer) => { openAppTab("docs", computer); } },
    { id: "sheets.new-tab", label: "Sheets", icon: LayoutGrid, order: 60, run: (_ctx, computer) => { openAppTab("sheets", computer); } },
    { id: "calendar.new-tab", label: "Calendar", icon: Calendar, order: 70, run: (_ctx, computer) => { openAppTab("calendar", computer); } },
    { id: "mail.new-tab", label: "Mail", icon: Mail, order: 80, run: (_ctx, computer) => { openAppTab("mail", computer); } },
  ],
});
