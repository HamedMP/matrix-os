import { Globe, MonitorPlay } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { lazyPreloaded } from "@/platform/lazy";
import { useWorkspace } from "@/platform/workspace";
import { AGENT_PANEL, AGENT_TAB, openRunsTab, RUNS_TAB } from "./navigate";

/**
 * Agent browser use (Figma 84.1–84.8, 84.15–84.17, 20.3, 20.7): agents drive browser windows on a
 * computer; the owner watches live, approves risky steps, takes control and hands back.
 * - tab `agent-browser` (params.runId): the agent's window with banner and steps (20.3, 84.4)
 * - tab `browser-runs`: every agent window by computer (84.15)
 * - right panel `browser-use.agent`: follows the active chat's run (84.1, 84.17)
 * - `ChatBrowserRuns` (AgentBrowserPanel.tsx): the run cards a chat transcript mounts (84.1–84.8)
 * Settings › Browser (20.7, 84.16) lives in features/settings/pages/Browser.tsx.
 */
// Dev builds only (captures, deep links): `?browserUse=runs` opens the Browsers tab, `?browserUse=run:<id>`
// an agent's window on the primary, `?browserUse=panel` the Agent browser panel. Fixed ids keep hot reloads idempotent.
if (import.meta.env.DEV && typeof location !== "undefined") {
  const open = new URLSearchParams(location.search).get("browserUse") ?? "";
  queueMicrotask(() => {
    if (open === "runs") openRunsTab();
    else if (open === "panel") { if (useWorkspace.getState().rightPanel !== AGENT_PANEL) useWorkspace.getState().toggleRightPanel(AGENT_PANEL); }
    else if (open.startsWith("run:")) {
      const runId = open.slice(4, 132);
      useWorkspace.getState().openTab({ id: `agent-browser-primary-${runId}`, kind: AGENT_TAB, title: "Agent browser", computer: "primary", params: { runId } });
    }
  });
}

const AgentBrowserSurface = lazyPreloaded(() => import("./AgentBrowserSurface"), "AgentBrowserSurface");
const BrowsersSurface = lazyPreloaded(() => import("./BrowsersSurface"), "BrowsersSurface");
const AgentBrowserPanel = lazyPreloaded(() => import("./AgentBrowserPanel"), "AgentBrowserPanel");

export default defineFeature({
  id: "browser-use",
  surfaces: {
    [AGENT_TAB]: { icon: Globe, component: AgentBrowserSurface },
    [RUNS_TAB]: { icon: MonitorPlay, component: BrowsersSurface },
  },
  rightPanels: [{ id: AGENT_PANEL, title: "Agent browser", component: AgentBrowserPanel }],
  commands: [
    { id: "browser-use.runs", title: "Agents browsing", group: "Browser", icon: MonitorPlay, run: (ctx) => { openRunsTab(ctx.activeTab?.computer ?? null); } },
    { id: "browser-use.panel", title: "Show agent browser panel", group: "Browser", icon: Globe, run: (ctx) => { ctx.toggleRightPanel(AGENT_PANEL); } },
  ],
});
