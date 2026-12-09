import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { AgentPageView } from "./AgentPageView.js";
import { MissionBoard } from "./MissionBoard.js";

/**
 * Mission control surface: the Board, and agent pages opened from it (breadcrumbs lead back).
 * swarm-stub: WS-4 folds this into the Agents page as the Board tab (Running · Board · Rabbits · Activity).
 */
export function MissionControlApp({ client, initialAgent = null }: { client: AgentsMissionClient; initialAgent?: string | null }) {
  const [agent, setAgent] = useState<string | null>(initialAgent);
  if (agent) return <AgentPageView key={agent} client={client} lineageId={agent} onOpenAgent={setAgent} onBack={() => setAgent(null)} />;
  return <MissionBoard client={client} onOpenAgent={setAgent} />;
}
