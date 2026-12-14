import { findLiveSpace, spaceName, tabName, terminalsByAddress } from "@mos/client";
import type { SpaceId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { StateMessage } from "@mos/ui/components/state-message";
import { StatusDot } from "@mos/ui/components/status";
import { Tag } from "@mos/ui/components/tag";
import { Layers, LayoutGrid, Unplug } from "lucide-react";
import { useState } from "react";

import { computerMeta, computerStatus, plural } from "../labels";
import { selectedTab, useWorkspace } from "../terminal/store";
import { TerminalWorkspace } from "../terminal/workspace";
import { useWorld } from "../world";
import { useEndLive } from "./end-live";
import { LiveTabCard } from "./live-tab-card";
import { liveWorkspaceKey, openLiveTab, openLiveTerminal } from "./open-live";
import { useComputers } from "./use-computers";

export const LiveSpacePlace = ({ spaceId }: { readonly spaceId: SpaceId }) => {
  const state = useComputers();
  const world = useWorld();
  const key = liveWorkspaceKey(spaceId);
  const workspace = useWorkspace(key);
  const [overview, setOverview] = useState(false);
  const ending = useEndLive();
  const ref = findLiveSpace(state, spaceId);
  const computer = world.computers.find((candidate) => candidate.id === ref?.computer.id);

  if (!ref || !computer) {
    return (
      <StateMessage
        icon={<Unplug />}
        title="This Space is not reachable"
        body="It lives on another computer that is offline or was removed. It comes back when that computer is online."
      />
    );
  }

  const byAddress = terminalsByAddress(ref.world);
  const showing = selectedTab(workspace) && !overview;
  const open = (action: () => void) => {
    action();
    setOverview(false);
  };

  return (
    <div className="flex size-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Layers className="size-4 text-muted-foreground" aria-hidden="true" />
        <h1 className="truncate text-heading">{spaceName(ref.space)}</h1>
        <Tag>Live</Tag>
        <span className="flex min-w-0 items-center gap-1.5 truncate text-small text-muted-foreground">
          <StatusDot status={computerStatus(computer)} />
          {`Live from ${computer.name} · ${computerMeta(computer)}`}
        </span>
        <span className="flex-1" />
        {selectedTab(workspace) ? (
          <Button onClick={() => setOverview(!overview)}>
            <LayoutGrid />
            {overview ? "Back to terminals" : "All tabs"}
          </Button>
        ) : null}
      </header>
      {showing ? (
        <div className="min-h-0 flex-1">
          <TerminalWorkspace workspaceKey={key} computer={computer} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pt-4 pb-8">
          <p className="text-small text-muted-foreground">
            {`${plural(ref.space.tabs.length, "tab")}${ref.space.folder ? ` · ${ref.space.folder}` : ""}. These are the same running terminals; closing a pane here leaves them running.`}
          </p>
          {ending.problem ? <p className="text-small text-status-failed-text">{ending.problem}</p> : null}
          {ref.space.tabs.length === 0 ? (
            <StateMessage
              icon={<Layers />}
              title="No tabs in this Space"
              body="Tabs you open in this Space on the other computer show up here."
            />
          ) : (
            ref.space.tabs.map((tab, index) => (
              <LiveTabCard
                key={tab.id}
                tab={tab}
                name={tabName(tab, index, byAddress)}
                world={ref.world}
                onOpenTab={() => open(() => openLiveTab(key, tab, ref.world))}
                onOpen={(terminal) => open(() => openLiveTerminal(key, terminal))}
                onEnd={(terminal) => ending.ask({ computerId: computer.id, computerName: computer.name, terminal })}
              />
            ))
          )}
        </div>
      )}
      {ending.dialog}
    </div>
  );
};
