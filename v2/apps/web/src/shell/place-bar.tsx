import { listPortAgents } from "@mos/client";
import { ComputerId } from "@mos/contracts";
import { NewSessionMenu, type MenuAgent } from "@mos/ui/components/new-session-menu";
import { toast } from "@mos/ui/lib/toast";
import { startTarget } from "../library/scope";
import { computersPort } from "../computers/use-computers";
import { runNewTerminal } from "../terminal/keys";
import { activeLook, displayFacts } from "../terminal/looks";
import { useCallback, type ReactElement } from "react";
import { IconButton } from "@mos/ui/components/icon-button";
import { PlaceTab } from "@mos/ui/components/place-tab";
import { AgentIcon, agentNames } from "@mos/ui/components/agent-icon";
import { AgentStatus } from "@mos/ui/components/agent-status";
import { Button } from "@mos/ui/components/button";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { List, PanelLeft, Plus } from "lucide-react";

import { useBindings } from "../keyboard/keymap";
import { goToPlace } from "../keyboard/navigation";
import { closePlace, placeKey, usePlaces, type Place } from "../keyboard/places";
import { setFinderOpen } from "../library/finder";
import { placeView, type PlaceView } from "../library/place-view";
import { useEffectiveScope } from "../library/live";
import { workspaceKeyOf } from "../terminal/actions";
import { factsFor, paneAgent, paneName, useTerminalFacts } from "../terminal/facts";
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
  const facts = useTerminalFacts();
  const currentKey = current ? placeKey(current) : undefined;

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
      icon: <AgentIcon agent={paneAgent(paneFacts)?.harness ?? paneFacts?.agent?.harness} />,
      label: paneName(pane, paneFacts),
      ...(status === "idle" ? {} : { status: <AgentStatus status={status} /> }),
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
                  const next = closePlace(key);
                  if (active && next) void goToPlace(router, next);
                }}
                {...(index < 9 ? { hint: `${bindings.place}${index + 1}` } : {})}
                {...(active ? { closeHint: `${bindings.place}W` } : {})}
              />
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
        <IconButton label="Find any session ⌘K" icon={<List />} onClick={() => setFinderOpen(true)} />
      </span>
    </div>
  );
};

export const ScopeNewSessionMenu = ({ trigger, side }: { trigger: ReactElement; side?: "top" | "bottom" }) => {
  const world = useWorld();
  const router = useRouter();
  const scope = useEffectiveScope();
  const local = useTerminals();
  const target = startTarget(world, scope);
  const computerId = target?.computerId;
  const port = world.computers.find((computer) => computer.id === computerId)?.isThisComputer
    ? local
    : computerId
      ? computersPort().terminals(computerId)
      : null;
  const listAgents = useCallback((id: string) => listPortAgents(port, ComputerId.parse(id)), [port]);
  const launch = async (agentId: MenuAgent) => {
    if (!port || !target) return;
    const look = activeLook();
    const key = workspaceKeyOf(target.computerId);
    if (!look || workspaceOf(key).tabs.length >= 32) {
      toast({ title: `Couldn’t start ${agentNames[agentId]}`, tone: "failed" });
      return;
    }
    try {
      const sessionId = await port.start({
        agentId,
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
      void router.navigate({ to: "/computers/$computerId", params: { computerId: target.computerId } });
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
