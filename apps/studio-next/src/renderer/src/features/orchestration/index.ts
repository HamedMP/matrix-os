import { Target } from "lucide-react";
import { SwarmIcon } from "@matrix-os/studio-ui";
import { defineFeature } from "@/platform/feature";
import { lazyPreloaded } from "@/platform/lazy";
import { GOAL_TAB, openGoalTab, openOrchestrator, ORCHESTRATOR_TAB } from "./open";

/**
 * The orchestration layer (Figma section 94): the Matrix orchestrator's lane with plans to approve
 * (94.1), a goal's page with Limits, Pause and the conductor Timeline (94.5-94.7), and Settings ›
 * Watches and hooks (`WatchesHooksPage`, 94.4) for the Settings owner to mount.
 * Other features open a goal with `openGoalTab(goalId, title)` from `./open`.
 */
const OrchestratorSurface = lazyPreloaded(() => import("./OrchestratorSurface"), "OrchestratorSurface");
const GoalSurface = lazyPreloaded(() => import("./GoalSurface"), "GoalSurface");

// Dev builds only (captures): `?orchestration=lane` opens the lane, `?orchestration=goal:<id>` a goal page.
if (import.meta.env.DEV && typeof location !== "undefined") {
  const open = new URLSearchParams(location.search).get("orchestration") ?? "";
  queueMicrotask(() => {
    if (open === "lane") openOrchestrator();
    else if (open.startsWith("goal:")) {
      const [id = "", view] = open.slice(5, 140).split("/");
      openGoalTab(id, "Goal", view === "timeline" || view === "agents" || view === "results" ? view : "overview");
    }
  });
}

export default defineFeature({
  id: "orchestration",
  surfaces: {
    [ORCHESTRATOR_TAB]: { icon: SwarmIcon, component: OrchestratorSurface },
    [GOAL_TAB]: { icon: Target, component: GoalSurface },
  },
  commands: [
    { id: "orchestration.open", title: "Matrix orchestrator", group: "Agents", icon: SwarmIcon, run: () => { openOrchestrator(); } },
  ],
});
