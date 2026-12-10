import { useState } from "react";
import type { AgentsMissionClient } from "@matrix-os/client";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { FleetDrawer } from "./FleetDrawer.js";
import { FleetStrip } from "./FleetStrip.js";
import { MissionSheet } from "./MissionSheet.js";
import { MoveDialog } from "./MoveDialog.js";
import { HeavyQueuePanel } from "./RunningPanels.js";
import { useLiveRefresh } from "./use-live-refresh.js";

/** Figma 85.10 adds capacity alerts above the existing Running cards when jobs are held. */
export function MissionRunningQueue({ client }: { client: AgentsMissionClient }) {
  const [fleetOpen, setFleetOpen] = useState(false);
  const [moving, setMoving] = useState<string[] | null>(null);
  const fleet = useSectionResource((signal) => client.fleet.get({ signal }), "running-fleet");
  const waiting = fleet.data?.computers.filter((computer) => computer.state === "saturated" && computer.queuedCount > 0) ?? [];
  const hasQueue = waiting.length > 0;
  const queue = useSectionResource((signal) => hasQueue ? client.heavyQueue.list({}, { signal }) : Promise.resolve(null), `running-queue:${hasQueue}`);
  const refresh = () => { fleet.reload(); queue.reload(); };
  useLiveRefresh(refresh, {
    failing: fleet.status === "error" || queue.status === "error",
    busy: fleet.status === "loading" || queue.status === "loading",
  });

  if (!fleet.data || (!hasQueue && !fleetOpen && !moving)) return null;
  return (
    <>
      {hasQueue ? <div className="mc-running-queue">
        <FleetStrip fleet={fleet.data} onOpen={() => setFleetOpen((open) => !open)} onMoveAgents={setMoving} />
        {waiting.map((computer) => (
          <HeavyQueuePanel key={computer.computerId} client={client} computer={computer}
            items={queue.data?.filter((item) => item.computerId === computer.computerId) ?? null}
            onChanged={refresh} onRetry={queue.status === "error" ? queue.reload : undefined} />
        ))}
      </div> : null}
      {fleetOpen ? <MissionSheet label="Fleet" onClose={() => setFleetOpen(false)}>
        <FleetDrawer client={client} onClose={() => setFleetOpen(false)} onMove={setMoving} />
      </MissionSheet> : null}
      {moving ? <MoveDialog key={moving.join(",")} client={client} nodeIds={moving} onClose={() => setMoving(null)}
        onMoved={() => { setMoving(null); refresh(); }} /> : null}
    </>
  );
}
