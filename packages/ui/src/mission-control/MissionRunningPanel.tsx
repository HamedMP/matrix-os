import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { MissionSheet } from "./MissionSheet.js";
import { HeavyQueuePanel } from "./RunningPanels.js";
import { useLiveRefresh } from "./use-live-refresh.js";

type RunningQueueReader = Pick<AgentsMissionClient, "fleet"> & {
  heavyQueue: Pick<AgentsMissionClient["heavyQueue"], "list">;
};

/** Figma 85.10 adds capacity alerts above the Running cards. The gateway reports held jobs here. */
export function MissionRunningQueue({ client }: { client: RunningQueueReader }) {
  const [fleetOpen, setFleetOpen] = useState(false);
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "running-fleet");
  const waiting = fleet.data?.computers.filter((computer) => computer.state === "saturated" && computer.queuedCount > 0) ?? [];
  const hasQueue = waiting.length > 0;
  const queue = useSectionResource((signal) => hasQueue ? client.heavyQueue.list({}, { signal }) : Promise.resolve(null), `running-queue:${hasQueue}`);
  const stale = fleet.stale || queue.stale;
  const refresh = () => { fleet.reload(); queue.reload(); };
  useLiveRefresh(refresh, {
    failing: fleet.status === "error" || queue.status === "error",
    busy: fleet.status === "loading" || queue.status === "loading",
  });

  if (!fleet.data || (!hasQueue && !fleetOpen)) return null;
  return (
    <>
      {hasQueue ? <div className="mc-running-queue">
        {stale ? <SectionStaleBanner text="Capacity data is stale · showing the last update" onRetry={refresh} /> : null}
        <FleetStrip fleet={fleet.data} onOpen={() => setFleetOpen((open) => !open)} />
        {waiting.map((computer) => (
          <HeavyQueuePanel key={computer.computerId} computer={computer}
            items={queue.data?.filter((item) => item.computerId === computer.computerId) ?? null}
            estimateKind={stale ? "unavailable" : "reported"}
            onRetry={!stale && queue.status === "error" ? queue.reload : undefined} />
        ))}
      </div> : null}
      {fleetOpen ? <MissionSheet label="Fleet" onClose={() => setFleetOpen(false)}>
        <FleetDrawer client={client} onClose={() => setFleetOpen(false)} />
      </MissionSheet> : null}
    </>
  );
}
