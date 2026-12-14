import { findLiveSpace, isLiveSpaceId } from "@mos/client";
import { ContextMenu } from "@mos/ui/components/context-menu";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { StateMark } from "@mos/ui/components/state-mark";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { List, PanelLeft, Pencil, Plus, X } from "lucide-react";

import { useComputers } from "../computers/use-computers";
import { useLibraryActions } from "../library/library-actions";
import { useFactsByComputer } from "../library/live";
import { useBindings } from "../keyboard/keymap";
import { goToPlace } from "../keyboard/navigation";
import { closePlace, placeKey, usePlaces, type Place } from "../keyboard/places";
import { setFinderOpen } from "../library/finder";
import { placeView, type PlaceView } from "../library/place-view";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, paneName } from "../terminal/facts";
import { paneStatus, SessionMark } from "../terminal/marks";
import { selectedTab, useAllWorkspaces } from "../terminal/store";
import { useWorld } from "../world";
import { toggleSidebar } from "./sidebar-state";

export const PlaceBar = ({ current, collapsed }: { current: Place | undefined; collapsed: boolean }) => {
  const world = useWorld();
  const router = useRouter();
  const places = usePlaces();
  const bindings = useBindings();
  const workspaces = useAllWorkspaces();
  const factsOf = useFactsByComputer();
  const remote = useComputers();
  const actions = useLibraryActions();
  const currentKey = current ? placeKey(current) : undefined;

  const showingView = useRouterState({ select: (state) => Reflect.get(state.location.search, "view") });

  const terminalView = (computerId: string, key: string): PlaceView | undefined => {
    if (showingView !== undefined && key === currentKey) return undefined;
    const workspace = workspaces[key];
    const tab = workspace ? selectedTab(workspace) : undefined;
    const pane = tab ? workspace?.panes[tab.focused] : undefined;
    if (!pane) return undefined;
    const paneFacts = factsFor(factsOf(computerId), pane.sessionId);
    const status = paneStatus(paneFacts);
    return {
      icon: <SessionMark facts={paneFacts} />,
      label: paneName(pane, paneFacts),
      ...(status === "idle" ? {} : { status: <StateMark status={status} /> }),
    };
  };

  return (
    <div
      role="tablist"
      aria-label="Places"
      className="flex h-titlebar shrink-0 items-center gap-1.25 pr-2 pl-2.25 app-drag"
    >
      {collapsed ? (
        <span className="app-no-drag">
          <IconButton label="Show sidebar ⌘B" icon={<PanelLeft />} onClick={toggleSidebar} />
        </span>
      ) : null}
      <span className="place-strip flex min-w-0 items-center gap-1.25 overflow-x-auto">
        {places.map((place, index) => {
          const key = placeKey(place);
          const live = place.kind === "space" ? findLiveSpace(remote, place.spaceId) : null;
          const view = live
            ? (terminalView(live.computer.id, key) ?? placeView(place, world))
            : placeView(place, world, (computerId) => terminalView(computerId, workspaceKeyOf(computerId)));
          if (!view) return null;
          const active = key === currentKey;
          const close = () => {
            const next = closePlace(key);
            if (active && next) void goToPlace(router, next);
          };
          const tab = (
            <PlaceTab
              icon={view.icon}
              label={place.kind === "all-computers" && active && showingView === "work" ? "Sessions" : view.label}
              status={view.status}
              active={active}
              onSelect={() => void goToPlace(router, place)}
              onClose={close}
              {...(index < 9 ? { hint: `${bindings.place}${index + 1}` } : {})}
              {...(active ? { closeHint: `${bindings.place}W` } : {})}
            />
          );
          if (place.kind !== "space" || isLiveSpaceId(place.spaceId)) {
            return (
              <span key={key} className="app-no-drag">
                {tab}
              </span>
            );
          }
          return (
            <span key={key} className="app-no-drag">
              <ContextMenu
                actions={[
                  {
                    id: "edit-space",
                    label: "Edit Space",
                    icon: <Pencil />,
                    onSelect: (anchor) => actions.edit({ kind: "space", id: place.spaceId }, anchor),
                  },
                  { id: "close", label: "Close tab", icon: <X />, shortcut: `${bindings.place}W`, onSelect: close },
                ]}
              >
                {tab}
              </ContextMenu>
            </span>
          );
        })}
      </span>
      <span className="app-no-drag" data-finder-anchor="">
        <IconButton size="sm" label="Open place" icon={<Plus />} onClick={() => setFinderOpen(true)} />
      </span>
      <span className="flex-1" />
      <span className="app-no-drag">
        <IconButton label="Find any session ⌘K" icon={<List />} onClick={() => setFinderOpen(true)} />
      </span>
      {actions.ui}
    </div>
  );
};
