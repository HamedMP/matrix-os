import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { StateMark } from "@mos/ui/components/state-mark";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { List, PanelLeft, Plus, Search } from "lucide-react";
import { use } from "react";

import { appsSearchShortcut, focusAppsSearch } from "../apps/place";
import { AppsSearchContext, navigateApps } from "../apps/shell";
import { useBindings } from "../keyboard/keymap";
import { closeActivePlace, goToPlace } from "../keyboard/navigation";
import { closePlace, placeKey, usePlaces, type Place } from "../keyboard/places";
import { setFinderOpen } from "../library/finder";
import { placeView, type PlaceView } from "../library/place-view";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, paneName, useTerminalFacts } from "../terminal/facts";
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
  const facts = useTerminalFacts();
  const searchRef = use(AppsSearchContext);
  const currentKey = current ? placeKey(current) : undefined;
  const appsLocation =
    current?.kind === "apps"
      ? current.search
      : current?.kind === "installed-app"
        ? { computerId: current.computerId }
        : undefined;

  const showingPage = useRouterState({ select: (state) => Reflect.get(state.location.search, "view") !== undefined });

  const terminalView = (computerId: string): PlaceView | undefined => {
    if (showingPage && current?.kind === "computer" && current.computerId === computerId) return undefined;
    const workspace = workspaces[workspaceKeyOf(computerId)];
    const tab = workspace ? selectedTab(workspace) : undefined;
    const pane = tab ? workspace?.panes[tab.focused] : undefined;
    if (!pane) return undefined;
    const paneFacts = factsFor(facts, pane.sessionId);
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
      className="flex h-10.5 shrink-0 items-center gap-1.25 pr-2 pl-2.25 app-drag"
    >
      {collapsed ? (
        <span className="app-no-drag">
          <IconButton label="Show sidebar ⌘B" icon={<PanelLeft />} onClick={toggleSidebar} />
        </span>
      ) : null}
      <span className="place-strip flex min-w-0 items-center gap-1.25 overflow-x-auto">
        {places.map((place, index) => {
          const key = placeKey(place);
          const view = placeView(place, world, terminalView);
          if (!view) return null;
          const active = key === currentKey;
          return (
            <span key={key} className="app-no-drag">
              <PlaceTab
                icon={view.icon}
                label={view.label}
                status={view.status}
                active={active}
                onSelect={() => void goToPlace(router, place)}
                onClose={() => {
                  if (active) closeActivePlace(router);
                  else closePlace(key);
                }}
                {...(index < 9 ? { hint: `${bindings.place}${index + 1}` } : {})}
                {...(active ? { closeHint: `${bindings.place}W` } : {})}
              />
            </span>
          );
        })}
      </span>
      <span className="app-no-drag" data-finder-anchor="">
        <IconButton size="sm" label="Open place" icon={<Plus />} onClick={() => setFinderOpen(true)} />
      </span>
      <span className="flex-1" />
      <span className="app-no-drag">
        {appsLocation ? (
          <IconButton
            label={`Search apps · ${appsSearchShortcut}`}
            icon={<Search />}
            onClick={() =>
              focusAppsSearch(searchRef?.current, appsLocation, (search) => void navigateApps(router, search))
            }
          />
        ) : (
          <IconButton label="Find any session ⌘K" icon={<List />} onClick={() => setFinderOpen(true)} />
        )}
      </span>
    </div>
  );
};
