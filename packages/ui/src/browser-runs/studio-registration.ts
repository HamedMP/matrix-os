import { Globe, MousePointerClick } from "lucide-react";
import { registerSettingsPage, settingsPages } from "../settings/registry.js";
import { registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_BUILTIN_PATH, BROWSER_RUNS_FLAG, BROWSER_RUNS_TITLE, browserRunsTabRef } from "./default-client.js";
import { AgentBrowserTab, BrowserRunsSurface, BrowserSettingsPage } from "./surfaces.js";

/**
 * Registers agent browser use with Studio: the right panel "Agent browser" tab, the `__browser-runs__`
 * tab surface (84.15), "Open browser runs" in ⌘K, and Settings › Browser (Agent access, 84.16).
 * Idempotent; returns one function that removes what this call added.
 */
export function registerBrowserRunsStudio(host: StudioHost): () => void {
  const undo: Array<() => void> = [];
  if (!rightPanelTabs.get("agent-browser")) {
    // After Preview (40) in the right-panel icon strip, before Tests & CI (300). Preview owns 3b.14's globe, so the
    // agent acting in a browser gets its own icon.
    undo.push(registerRightPanelTab({ id: "agent-browser", label: "Agent browser", icon: MousePointerClick, order: 45, flag: BROWSER_RUNS_FLAG, component: AgentBrowserTab }));
  }
  if (!tabSurfaces.get(`builtin:${BROWSER_RUNS_BUILTIN_PATH}`)) {
    undo.push(registerTabSurface({ id: `builtin:${BROWSER_RUNS_BUILTIN_PATH}`, kind: "builtin", path: BROWSER_RUNS_BUILTIN_PATH, title: BROWSER_RUNS_TITLE, icon: Globe, flag: BROWSER_RUNS_FLAG, component: BrowserRunsSurface }));
  }
  if (!studioCommands.get("browser-runs.open")) {
    undo.push(registerStudioCommand({
      id: "browser-runs.open", title: "Open browser runs", group: "Browser", icon: Globe, flag: BROWSER_RUNS_FLAG,
      keywords: ["agent browser", "browser use", "approvals", "take control"], run: () => host.openTab(browserRunsTabRef(), { title: BROWSER_RUNS_TITLE }),
    }));
  }
  if (!settingsPages.get("browser")) {
    undo.push(registerSettingsPage({
      id: "browser", group: "workspace", order: 20, label: "Browser", icon: Globe, flag: BROWSER_RUNS_FLAG,
      keywords: ["agent access", "sign-ins", "approvals"], load: async () => BrowserSettingsPage,
    }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}
