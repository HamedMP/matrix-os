import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useMatchRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowUpRight, Layers, LayoutList, Plus } from "lucide-react";
import { useState } from "react";

import { computerIcon, computerMeta, computerStatus } from "../labels";
import { Finder, setFinderOpen } from "../library/finder";
import { useAllItems, useEffectiveScope } from "../library/live";
import { ScopedTabs } from "../library/scoped-tabs";
import { ProjectsSection, SpacesSection } from "../library/sidebar-sections";
import { ChatSidebar } from "../chat/chat-sidebar";
import { FilesSidebar } from "../files/files-sidebar";
import { useWorld } from "../world";
import { useBindings } from "../keyboard/keymap";
import { SettingsSidebar } from "../settings/settings-sidebar";
import { QuickStarts } from "../terminal/sidebar-footer";

type SectionId = "computers" | "projects" | "spaces";

export const Sidebar = () => {
  const matchRoute = useMatchRoute();
  if (matchRoute({ to: "/settings" }) !== false) return <SettingsSidebar />;
  if (matchRoute({ to: "/files" }) !== false || matchRoute({ to: "/file" }) !== false) return <FilesSidebar />;
  if (matchRoute({ to: "/chats/$tabId" }) !== false) return <ChatSidebar />;
  return <LibrarySidebar />;
};

const runningLabel = (count: number) => `${count} running`;

const LibrarySidebar = () => {
  const router = useRouter();
  const world = useWorld();
  const bindings = useBindings();
  const scope = useEffectiveScope();
  const items = useAllItems();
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
        <ScopedTabs />
      </div>
      <div className="shrink-0 px-2">
        <QuickStarts />
      </div>
      <Finder />
    </nav>
  );
};
