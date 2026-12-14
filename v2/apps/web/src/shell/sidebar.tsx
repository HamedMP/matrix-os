import { NewTerminalMenuButton } from "@mos/ui/components/new-session-menu";
import { Button } from "@mos/ui/components/button";
import { QuickStart, QuickStarts } from "@mos/ui/components/quick-start";
import { arrangeSessionTree, SessionTreeRow, type SessionTreeData } from "@mos/ui/components/session-tree-row";
import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useMatchRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowUpRight, Layers, LayoutList, MessageSquare, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { computerIcon, computerMeta, computerShortName, computerStatus } from "../labels";
import { Finder, setFinderOpen } from "../library/finder";
import { itemInScope, openItem, useAllItems, useEffectiveScope, type LiveItem } from "../library/live";
import { openNewChat } from "../chat/open";
import { ScopedTabs, scopeName } from "../library/scoped-tabs";
import { ProjectsSection, SpacesSection } from "../library/sidebar-sections";
import { FilesSidebar } from "../files/files-sidebar";
import { useWorld } from "../world";
import { useBindings } from "../keyboard/keymap";
import { placeOfMatch } from "../keyboard/navigation";
import { SettingsSidebar } from "../settings/settings-sidebar";
import { activeSessionTab, closeSessionTab, publishVisibleTabs } from "../terminal/session-tabs";
import { workspaceOf } from "../terminal/store";

import { ScopeNewSessionMenu } from "./place-bar";

type SectionId = "computers" | "projects" | "spaces";

export const Sidebar = () => {
  const matchRoute = useMatchRoute();
  if (matchRoute({ to: "/settings" }) !== false) return <SettingsSidebar />;
  if (matchRoute({ to: "/files" }) !== false || matchRoute({ to: "/file" }) !== false) return <FilesSidebar />;
  return <LibrarySidebar />;
};

const runningLabel = (count: number) => `${count} running`;

const LibrarySidebar = () => {
  const router = useRouter();
  const world = useWorld();
  const bindings = useBindings();
  const scope = useEffectiveScope();
  const items = useAllItems();
  const childIds = new Set<string>(world.sessions.flatMap((session) => (session.parentId ? [session.id] : [])));
  const hasSessionTree = items.some(
    (item) => item.sessionIds.some((id) => childIds.has(id)) && itemInScope(world, scope, item),
  );
  const [closed, setClosed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setClosed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !closed.includes(id);
  const running = (computerId?: string) =>
    items.filter((item) => item.status === "working" && (computerId === undefined || item.computerId === computerId))
      .length;
  const allSessions = useRouterState({
    select: (state) =>
      state.location.pathname === "/computers" && Reflect.get(state.location.search, "view") === "work",
  });

  return (
    <nav aria-label="Library" className="flex min-h-0 w-full flex-col pt-0.5 pb-2">
      <div className="shrink-0 px-2 pb-2" data-finder-anchor="">
        <SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={() => setFinderOpen(true)} />
      </div>
      {/* Rows keep their height; only this middle part scrolls, so a long Tabs list never squeezes the rest. */}
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-2 *:shrink-0">
        <SidebarRow
          icon={<LayoutList />}
          label="All sessions"
          selected={allSessions}
          meta={items.length}
          render={
            <Link to="/computers" search={{ view: "work" }} activeOptions={{ exact: true, includeSearch: true }} />
          }
        />
        <span className="my-1.5 h-px shrink-0 bg-border" aria-hidden="true" />
        <SectionHeader
          label="Computers"
          count={world.computers.length}
          expanded={isOpen("computers")}
          onToggle={() => toggle("computers")}
          hint="⌥C"
          actions={
            <span className="flex items-center gap-1">
              <IconButton
                size="sm"
                label="All computers"
                icon={<ArrowUpRight />}
                onClick={() => void router.navigate({ to: "/computers", search: { view: "overview" } })}
              />
              <IconButton
                size="sm"
                label="Add computer"
                icon={<Plus />}
                onClick={() => void router.navigate({ to: "/computers/add" })}
              />
            </span>
          }
        />
        {isOpen("computers") ? (
          <>
            <SidebarRow
              icon={<Layers />}
              label="All computers"
              title="All computers  ⌥0"
              selected={scope.kind === "all" && !allSessions}
              render={
                <Link
                  to="/computers"
                  search={{ view: "overview" }}
                  activeOptions={{ exact: true, includeSearch: true }}
                />
              }
              meta={
                <>
                  <span className="contents hints-computer:hidden">{runningLabel(running())}</span>
                  <span className="hidden hints-computer:contents">
                    <Kbd>⌥0</Kbd>
                  </span>
                </>
              }
            />
            {world.computers.map((computer, index) => {
              const count = running(computer.id);
              const online = computer.isThisComputer || computer.reachability === "online";
              return (
                <SidebarRow
                  key={computer.id}
                  icon={computerIcon(computer)}
                  label={computer.name}
                  title={index < 9 ? `${computer.name}  ${bindings.computer}${index + 1}` : computer.name}
                  after={<StatusDot status={computerStatus(computer)} />}
                  selected={scope.kind === "computer" && scope.computerId === computer.id}
                  render={
                    <Link
                      to="/computers/$computerId"
                      params={{ computerId: computer.id }}
                      search={{ view: "overview" }}
                    />
                  }
                  meta={
                    <>
                      <span className="contents hints-computer:hidden">
                        {online && count > 0 ? runningLabel(count) : computerMeta(computer)}
                      </span>
                      {index < 9 ? (
                        <span className="hidden hints-computer:contents">
                          <Kbd>{`${bindings.computer}${index + 1}`}</Kbd>
                        </span>
                      ) : null}
                    </>
                  }
                />
              );
            })}
          </>
        ) : null}
        <span className="my-1.5 h-px shrink-0 bg-border" aria-hidden="true" />
        <ProjectsSection expanded={isOpen("projects")} onToggle={() => toggle("projects")} />
        <span className="my-1.5 h-px shrink-0 bg-border" aria-hidden="true" />
        <SpacesSection expanded={isOpen("spaces")} onToggle={() => toggle("spaces")} />
        <span className="my-1.5 h-px shrink-0 bg-border" aria-hidden="true" />
        {hasSessionTree ? <ScopedSessionTree items={items} /> : <ScopedTabs />}
      </div>
      <div className="shrink-0 px-2">
        <QuickStarts label="Start here">
          <QuickStart icon={<MessageSquare />} label="New chat" keys="⌘N" onClick={() => openNewChat(router, world)} />
          <ScopeNewSessionMenu side="top" trigger={<NewTerminalMenuButton />} />
        </QuickStarts>
      </div>
      <Finder />
    </nav>
  );
};

const ScopedSessionTree = ({ items }: { items: readonly LiveItem[] }) => {
  const world = useWorld();
  const router = useRouter();
  const scope = useEffectiveScope();
  const bindings = useBindings();
  const [expanded, setExpanded] = useState(true);
  const [now, setNow] = useState(Date.now);
  const visible = items.filter((item) => itemInScope(world, scope, item));
  const linked = new Set(world.sessions.flatMap((session) => (session.parentId ? [session.parentId, session.id] : [])));
  const inTree = visible.filter(
    (item) => item.tab || scope.kind === "space" || item.sessionIds.some((id) => linked.has(id)),
  );
  const tabs = inTree.flatMap((item) => (item.tab ? [item.tab] : []));
  const active = activeSessionTab(router, world);
  const shownSpace = useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      const place = placeOfMatch(match);
      return place?.kind === "space" && Reflect.get(match?.search ?? {}, "view") === undefined ? place.spaceId : null;
    },
  });
  useEffect(() => publishVisibleTabs(tabs));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const sessions = new Map(world.sessions.map((session) => [session.id, session]));
  const computers = new Map(world.computers.map((computer) => [computer.id, computer]));
  const rows = inTree.map((item): SessionTreeData => {
    const { tab } = item;
    const computer = computers.get(item.computerId);
    const saved = item.session ?? item.sessionIds.map((id) => sessions.get(id)).find(Boolean);
    const selected =
      tab?.kind === "chat"
        ? active?.kind === "chat" && tab.id === active.id
        : tab?.kind === "terminal" &&
          ((active?.kind === "terminal" && tab.key === active.key && tab.tabId === active.tabId) ||
            (tab.spaceId === shownSpace && workspaceOf(tab.key).selected === tab.tabId));
    const index = tab ? tabs.indexOf(tab) : -1;
    return {
      id: saved?.id ?? item.sessionIds[0] ?? item.id,
      parentId: saved?.parentId,
      childKind: saved?.childKind,
      name: saved?.name,
      title: item.title,
      agent: saved?.harness ?? item.harness,
      icon: item.kind === "chat" && !item.harness ? <MessageSquare className="size-4 shrink-0" /> : undefined,
      status: item.status,
      computer: computer?.isThisComputer ? computerShortName(computer) : computer?.name,
      startedAt: saved?.startedAt,
      selected,
      numberHint: index >= 0 && index < 9 ? String(index + 1) : undefined,
      closeHint: selected ? `${bindings.session}W` : undefined,
      onSelect: () => openItem(router, item),
      onClose: tab ? () => closeSessionTab(router, world, tab) : undefined,
    };
  });
  const name = scopeName(world, scope);
  return (
    <>
      <SectionHeader
        label={`Tabs · ${name}`}
        count={rows.length}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        actions={
          <ScopeNewSessionMenu
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label={`New terminal in ${name} ⌘T`}>
                <Plus />
              </Button>
            }
          />
        }
      />
      {expanded && rows.length === 0 ? (
        <p className="px-2 py-1.5 text-small text-muted-foreground">Nothing open in {name}.</p>
      ) : null}
      {expanded && rows.length > 0 ? (
        <ul aria-label={`Sessions in ${name}`}>
          {arrangeSessionTree(rows).map((node) => (
            <SessionTreeRow key={node.session.id} node={node} showComputer={scope.kind !== "computer"} now={now} />
          ))}
        </ul>
      ) : null}
    </>
  );
};
