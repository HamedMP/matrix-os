import { Bell } from "lucide-react";
import { useMemo } from "react";
import { useAgentsSourceGeneration, type InventoryAgentsSource } from "../studio/computers/agents-inventory-source.js";
import { STUDIO_STATUS_ICONS } from "../studio/icon-map.js";
import { StatusItem } from "../studio/primitives/StatusItem.js";
import { registerStatusSegment, statusSegments } from "../studio/registry/registries.js";
import type { AgentsStatusFilter } from "./inbox-store.js";
import { runningSections } from "./running-sections.js";
import { useAgentsNeedsYou, type SharedAgentsInbox } from "./shared-inbox.js";
import { useAgentsInbox } from "./use-agents-inbox.js";

/** Both hosts use the same groups as Running and the same inbox as the rail badge. */
export function registerAgentStatusSegments(inbox: SharedAgentsInbox, source: InventoryAgentsSource, openAgents: () => void) {
  const open = (filter: AgentsStatusFilter) => {
    inbox.store().runningCommand?.select(filter);
    openAgents();
  };
  if (!statusSegments.get("agents-working")) registerStatusSegment({
    id: "agents-working", side: "right", order: 10, flag: "studio_v2_agents",
    component: function WorkingSegment() {
      useAgentsSourceGeneration(source);
      const computers = useAgentsInbox(inbox.store());
      const count = useMemo(() => runningSections(computers, "Status", null).find(group => group.attention === "working")?.groups.length ?? 0, [computers]);
      return count ? <StatusItem data-agent-status="working" icon={STUDIO_STATUS_ICONS.working} onClick={() => open("working")}>{count} working</StatusItem> : null;
    },
  });
  if (!statusSegments.get("agents-needs-you")) registerStatusSegment({
    id: "agents-needs-you", side: "right", order: 20, flag: "studio_v2_agents",
    component: function NeedsYouSegment() {
      useAgentsSourceGeneration(source);
      const count = useAgentsNeedsYou(inbox);
      return count ? <StatusItem data-agent-status="needs-you" icon={Bell} onClick={() => open("needs-you")}>{count} need you</StatusItem> : null;
    },
  });
}
