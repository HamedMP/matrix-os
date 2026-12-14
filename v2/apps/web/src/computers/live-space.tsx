import { findLiveSpace, spaceName, tabName, terminalsByAddress } from "@mos/client";
import type { SpaceId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { InlineTitle } from "@mos/ui/components/inline-title";
import { StateMessage } from "@mos/ui/components/state-message";
import { Tag } from "@mos/ui/components/tag";
import { useNavigate, useSearch, useRouter } from "@tanstack/react-router";
import { Layers, Unplug } from "lucide-react";

import { computerMeta, plural } from "../labels";
import { PlaceOverview } from "../library/place-overview";
import { Quiet } from "../library/place-lists";
import { selectedTab, useWorkspace } from "../terminal/store";
import { TerminalWorkspace } from "../terminal/workspace";
import { useWorld } from "../world";
import { useLiveEdit, type LivePort } from "./live-edits";
import { peerTerminals, hiddenFinished } from "./live-machines";
import { PeerSpaces } from "./peer-spaces";
import { LiveTabCard } from "./live-tab-card";
import { liveWorkspaceKey, openLiveSession, openLiveTab, openLiveTerminal } from "./open-live";
import { computersPort, useComputers } from "./use-computers";

/** A Space running on another computer: its page, or its terminals once a tab is open. */
export const LiveSpacePlace = ({ spaceId }: { readonly spaceId: SpaceId }) => {
  const state = useComputers();
  const router = useRouter();
  const world = useWorld();
  const { view } = useSearch({ from: "/spaces/$spaceId" });
  const navigate = useNavigate({ from: "/spaces/$spaceId" });
  const key = liveWorkspaceKey(spaceId);
  const workspace = useWorkspace(key);
  const { run, notice, busy } = useLiveEdit();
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
    return <TerminalWorkspace workspaceKey={key} computer={computer} />;
  }

  const port: LivePort | null = computersPort().terminals(computer.id);
  const edit = port?.editLive;
  const targets = peerTerminals(state, ref.world);
  const hidden = hiddenFinished(ref.world);
  const byAddress = terminalsByAddress(ref.world);
  const showTerminals = (action: () => void) => {
    action();
    void navigate({ search: {} });
  };

  const tabs = (
    <div className="flex flex-col gap-3">
      <Quiet>
        {`${plural(ref.space.tabs.length, "tab")}${hidden ? ` · ${hidden} finished terminals hidden on ${computer.name}` : ""}${ref.space.folder ? ` · ${ref.space.folder}` : ""} · Ending a terminal stops it in every attached app.`}
      </Quiet>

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
            targets={targets}
            onOpen={(terminal) => {
              if (terminal.sessionId) return showTerminals(() => openLiveTerminal(key, terminal));
              const id = targets.get(terminal.address);
              const peer = world.sessions.find((session) => session.id === id);
              if (peer) openLiveSession(router, state, peer);
            }}
            computer={computer}
            space={ref.space}
            port={port}
          />
        ))
      )}
    </div>
  );

  return (
    <PlaceOverview
      scope={{ kind: "space", spaceId }}
      view={view}
      onView={(next) => void navigate({ search: { view: next } })}
      header={{
        icon: <Layers aria-hidden="true" />,
        title: (
          <>
            {edit && !busy ? (
              <InlineTitle
                value={spaceName(ref.space)}
                editLabel="Rename Space · ↵"
                onCommit={(title) => void run(() => edit({ kind: "renameSpace", spaceId: ref.space.id, title }))}
              />
            ) : (
              <h1 className="truncate text-title">{spaceName(ref.space)}</h1>
            )}
            <Tag>Live</Tag>
          </>
        ),
        caption: `Live from ${computer.name} · ${computerMeta(computer)}`,
        actions: edit ? (
          <Button
            title="New tab · ⌘T"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const created = await edit({ kind: "newTab", spaceId: ref.space.id });
                void navigate({ search: { view: "tabs" } });
                return created;
              }, false)
            }
          >
            New tab
          </Button>
        ) : null,
      }}
      lead={
        <>
          {notice}
          {view === "computers" ? <PeerSpaces state={state} world={ref.world} /> : null}
        </>
      }
      pages={{ tabs }}
    />
  );
};
