import { findLiveSpace, spaceName, tabName, terminalsByAddress } from "@mos/client";
import type { SpaceId } from "@mos/contracts";
import { StateMessage } from "@mos/ui/components/state-message";
import { Tag } from "@mos/ui/components/tag";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Layers, Unplug } from "lucide-react";

import { computerMeta, plural } from "../labels";
import { PlaceOverview } from "../library/place-overview";
import { Quiet } from "../library/place-lists";
import { selectedTab, useWorkspace } from "../terminal/store";
import { TerminalWorkspace } from "../terminal/workspace";
import { useWorld } from "../world";
import { useEndLive } from "./end-live";
import { LiveTabCard } from "./live-tab-card";
import { liveWorkspaceKey, openLiveTab, openLiveTerminal } from "./open-live";
import { useComputers } from "./use-computers";

/** A Space running on another computer: its page, or its terminals once a tab is open. */
export const LiveSpacePlace = ({ spaceId }: { readonly spaceId: SpaceId }) => {
  const state = useComputers();
  const world = useWorld();
  const { view } = useSearch({ from: "/spaces/$spaceId" });
  const navigate = useNavigate({ from: "/spaces/$spaceId" });
  const key = liveWorkspaceKey(spaceId);
  const workspace = useWorkspace(key);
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

  if (view === undefined && selectedTab(workspace)) {
    return (
      <>
        <TerminalWorkspace workspaceKey={key} computer={computer} />
        {ending.dialog}
      </>
    );
  }

  const byAddress = terminalsByAddress(ref.world);
  const showTerminals = (action: () => void) => {
    action();
    void navigate({ search: {} });
  };

  const tabs = (
    <div className="flex flex-col gap-3">
      <Quiet>
        {`${plural(ref.space.tabs.length, "tab")}${ref.space.folder ? ` · ${ref.space.folder}` : ""}. These are the same running terminals; closing a pane here leaves them running.`}
      </Quiet>
      {ending.problem ? <p className="text-small text-status-failed-text">{ending.problem}</p> : null}
      {ref.space.tabs.length === 0 ? (
        <Quiet>Tabs you open in this Space on the other computer show up here.</Quiet>
      ) : (
        ref.space.tabs.map((tab, index) => (
          <LiveTabCard
            key={tab.id}
            tab={tab}
            name={tabName(tab, index, byAddress)}
            world={ref.world}
            onOpenTab={() => showTerminals(() => openLiveTab(key, tab, ref.world))}
            onOpen={(terminal) => showTerminals(() => openLiveTerminal(key, terminal))}
            onEnd={(terminal) => ending.ask({ computerId: computer.id, computerName: computer.name, terminal })}
          />
        ))
      )}
    </div>
  );

  return (
    <>
      <PlaceOverview
        scope={{ kind: "space", spaceId }}
        view={view}
        onView={(next) => void navigate({ search: { view: next } })}
        header={{
          icon: <Layers aria-hidden="true" />,
          title: (
            <>
              <h1 className="truncate text-title">{spaceName(ref.space)}</h1>
              <Tag>Live</Tag>
            </>
          ),
          caption: `Live from ${computer.name} · ${computerMeta(computer)}`,
          actions: null,
        }}
        pages={{ tabs }}
      />
      {ending.dialog}
    </>
  );
};
