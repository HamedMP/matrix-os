import { ContextMenu } from "@mos/ui/components/context-menu";
import { useLibraryActions } from "../library/library-actions";
import { listPortAgents, findLiveSpace, isLiveSpaceId } from "@mos/client";
import { AgentLaunch, ComputerId } from "@mos/contracts";
import { NewSessionMenu, type MenuAgent } from "@mos/ui/components/new-session-menu";
import { toast } from "@mos/ui/lib/toast";
import { startTarget } from "../library/scope";
import { computersPort, useComputers } from "../computers/use-computers";
import { runNewTerminal } from "../terminal/keys";
import { activeLook, displayFacts } from "../terminal/looks";
import { use, useCallback, type ReactElement } from "react";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { AgentIcon, agentNames } from "@mos/ui/components/agent-icon";
import { AgentStatus } from "@mos/ui/components/agent-status";
import { Button } from "@mos/ui/components/button";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { List, PanelLeft, Pencil, Plus, Search, X } from "lucide-react";

import { appsSearchShortcut, focusAppsSearch } from "../apps/place";
import { AppsSearchContext, navigateApps } from "../apps/shell";

import { useBindings } from "../keyboard/keymap";
import { closeActivePlace, goToPlace } from "../keyboard/navigation";
import { closePlace, placeKey, usePlaces, type Place } from "../keyboard/places";
import { setFinderOpen } from "../library/finder";
import { placeView, type PlaceView } from "../library/place-view";
import { useEffectiveScope, useFactsByComputer } from "../library/live";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, paneAgent, paneName } from "../terminal/facts";
import { paneStatus } from "../terminal/marks";
import { openTab, selectedTab, useAllWorkspaces, workspaceOf } from "../terminal/store";
import { useTerminals, useWorld } from "../world";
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
  const searchRef = use(AppsSearchContext);
  const appsLocation =
    current?.kind === "apps"
      ? current.search
      : current?.kind === "installed-app"
        ? { computerId: current.computerId }
        : undefined;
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
      icon: <AgentIcon agent={paneAgent(paneFacts)?.harness ?? paneFacts?.agent?.harness} />,
      label: paneName(pane, paneFacts),
      ...(status === "idle" ? {} : { status: <AgentStatus status={status} /> }),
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
            if (active) closeActivePlace(router);
            else closePlace(key);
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
      <span className="app-no-drag">
        <ScopeNewSessionMenu
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label="New session">
              <Plus />
            </Button>
          }
        />
      </span>
      <span className="flex-1" />
      <span className="app-no-drag" data-finder-anchor="">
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
      {actions.ui}
    </div>
  );
};

export const ScopeNewSessionMenu = ({ trigger, side }: { trigger: ReactElement; side?: "top" | "bottom" }) => {
  const world = useWorld();
  const router = useRouter();
  const scope = useEffectiveScope();
  const local = useTerminals();
  const remote = useComputers();
  const live = scope.kind === "space" && isLiveSpaceId(scope.spaceId);
  const ref = live ? findLiveSpace(remote, scope.spaceId) : null;
  const target = ref
    ? { computerId: ref.computer.id, cwd: ref.space.folder }
    : live
      ? undefined
      : startTarget(world, scope);
  const computerId = target?.computerId;
  const port = world.computers.find((computer) => computer.id === computerId)?.isThisComputer
    ? local
    : computerId
      ? computersPort().terminals(computerId)
      : null;
  const listAgents = useCallback(
    async (id: string) =>
      (await listPortAgents(port, ComputerId.parse(id))).filter(
        (item) => AgentLaunch.shape.id.safeParse(item.id).success,
      ),
    [port],
  );
  const launch = async (agentId: MenuAgent) => {
    if (!port || !target) return;
    const look = activeLook();
    const key = ref ? `space:${ref.id}` : workspaceKeyOf(target.computerId);
    if (!look || workspaceOf(key).tabs.length >= 32) {
      toast({ title: `Couldn’t start ${agentNames[agentId]}`, tone: "failed" });
      return;
    }
    try {
      const sessionId = await port.start({
        agent: AgentLaunch.parse({ id: agentId, reference: null }),
        cwd: target.cwd,
        cols: 80,
        rows: 24,
        display: displayFacts(look, [9, 18]),
      });
      if (workspaceOf(key).tabs.length >= 32) {
        await port.end(sessionId);
        toast({ title: "Close a terminal tab before opening another", tone: "failed" });
        return;
      }
      openTab(key, { id: `pane-${crypto.randomUUID()}`, sessionId, title: agentNames[agentId], cwd: target.cwd });
      if (ref) void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: ref.id }, search: {} });
      else void router.navigate({ to: "/computers/$computerId", params: { computerId: target.computerId } });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast({
        title: `Couldn’t start ${agentNames[agentId]}`,
        tone: "failed",
        action: { label: "Retry", onSelect: () => void launch(agentId) },
      });
    }
  };
  return (
    <NewSessionMenu
      key={computerId}
      trigger={trigger}
      {...(side ? { side } : {})}
      target={computerId}
      listAgents={listAgents}
      onTerminal={() => runNewTerminal(router, world)}
      onAgent={(id) => void launch(id)}
      onNewSpace={() => void router.navigate({ to: "/spaces/new" })}
      onOpenWorktree={
        scope.kind === "project"
          ? () =>
              void router.navigate({
                to: "/projects/$projectId",
                params: { projectId: scope.projectId },
                search: { view: "checkouts" },
              })
          : undefined
      }
    />
  );
};
