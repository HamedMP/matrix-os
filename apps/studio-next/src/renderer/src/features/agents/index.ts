import { useEffect, useState } from "react";
import { defineFeature } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { SwarmIcon } from "@matrix-os/studio-ui";
import { AgentsPage } from "./AgentsPage";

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

/**
 * Agents (section 90, 3c.x): a full page that takes over the main card. Activity is live across
 * every computer; Running, Board and Rabbits hand off until mission control (85) lands.
 */
export default defineFeature({
  id: "agents",
  rail: { label: "Agents", icon: SwarmIcon, order: 20, useBadge: useNeedsYou },
  home: AgentsPage,
  takeover: true,
  commands: [{ id: "agents.activity", title: "Agents activity", group: "Go to", run: (ctx) => ctx.setRail("agents") }],
});
