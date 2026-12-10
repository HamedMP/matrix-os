import { useEffect, useState } from "react";
import { Activity, Bell, Bot, LayoutGrid, Plus, Send, Target } from "lucide-react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { SwarmIcon } from "@matrix-os/studio-ui";
import { AgentsPage } from "./AgentsPage";
import { NewAgentDialog } from "./NewAgentDialog";
import { useAgentRows } from "./sessions";
import { useAgentsView, type AgentsTab } from "./store";
import { SwarmSurface } from "./SwarmSurface";

const BADGE_POLL_MS = 30_000;

/** The rail dot: something on this computer needs the person (agents.inbox.counts). */
function useNeedsYou(): boolean {
  const client = useClient();
  const [needs, setNeeds] = useState(fixtureActive("figma"));
  useEffect(() => {
    if (fixtureActive("figma")) return;
    let cancelled = false;
    const read = () => client.agents.inbox.counts({})
      .then((counts) => { if (!cancelled) setNeeds(counts.needsYou > 0); })
      .catch((error: unknown) => console.warn("[agents] inbox counts unavailable", error instanceof Error ? error.name : "UnknownError"));
    void read();
    const timer = setInterval(read, BADGE_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [client]);
  return needs;
}

/** Opens the Agents page on a tab. Other features and the sidebar call these by command id. */
const goTo = (tab: AgentsTab) => (ctx: ShellContext) => {
  useAgentsView.getState().setTab(tab);
  ctx.setRail("agents");
};

function openSwarm(ctx: ShellContext): void {
  ctx.setRail("studio");
  ctx.openTab({ id: "swarm", kind: "swarm", title: "Swarm", computer: null, params: {} });
}

/**
 * Agents: the full page (Running 3c.1, Board 85.1, Activity 90.x), the Swarm tab (5.2) and New agent,
 * which any computer's "+" menu can open.
 *
 * Commands for navigation (the sidebar and palette): `agents.running`, `agents.board`, `agents.activity`,
 * `agents.new`, `agents.goal.new`, `swarm.open`.
 */
export default defineFeature({
  id: "agents",
  rail: { label: "Agents", icon: SwarmIcon, order: 20, useBadge: useNeedsYou },
  home: AgentsPage,
  takeover: true,
  sessions: { id: "agents", useRows: useAgentRows },
  surfaces: { swarm: { icon: Activity, component: SwarmSurface } },
  overlays: [NewAgentDialog],
  commands: [
    { id: "agents.running", title: "Agents · Running", group: "Go to", icon: SwarmIcon, run: goTo("running") },
    { id: "agents.board", title: "Board", group: "Go to", icon: Target, run: goTo("board") },
    { id: "agents.activity", title: "Agents activity", group: "Go to", icon: Bell, run: goTo("activity") },
    { id: "swarm.open", title: "Swarm overview", group: "Go to", icon: LayoutGrid, run: openSwarm },
    { id: "agents.new", title: "New agent…", group: "Agents", icon: Bot, run: () => useAgentsView.getState().openNewAgent() },
    // 3c.6: Running with checkboxes and one message box for every picked agent.
    { id: "agents.broadcast", title: "Send to several agents…", group: "Agents", icon: Send, run: (ctx) => { goTo("running")(ctx); useAgentsView.getState().setSelecting(true); } },
    { id: "agents.goal.new", title: "New goal…", group: "Agents", icon: Plus, run: (ctx) => { goTo("board")(ctx); useAgentsView.getState().setNewGoal(true); } },
  ],
  newTab: [
    { id: "agents.new-tab", label: "Agent…", icon: SwarmIcon, order: 12, run: (_ctx, computer) => useAgentsView.getState().openNewAgent(computer) },
    { id: "swarm.new-tab", label: "Swarm", icon: LayoutGrid, order: 13, run: (ctx) => openSwarm(ctx) },
    { id: "agents.goal-tab", label: "Goal on the Board…", icon: Target, order: 14, run: (ctx) => { goTo("board")(ctx); useAgentsView.getState().setNewGoal(true); } },
  ],
});
