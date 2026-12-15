import { IconButton } from "@mos/ui/components/icon-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SearchField } from "@mos/ui/components/search-field";
import { ResizeDivider } from "@mos/ui/components/resize-divider";
import { ScrollArea } from "@mos/ui/components/scroll-area";
import { SidebarSection } from "@mos/ui/components/sidebar-section";
import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link, useMatchRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowUpRight, Layers, LayoutList, Plus } from "lucide-react";

import { AppsShellSidebar } from "../apps/shell";
import { computerIcon, computerMeta, computerStatus } from "../labels";
import { Finder, setFinderOpen } from "../library/finder";
import { useAllItems, useEffectiveScope } from "../library/live";
import { scopeKey } from "../library/scope";
import { ScopedTabs } from "../library/scoped-tabs";
import { ProjectsSection, SpacesSection } from "../library/sidebar-sections";
import { ChatSidebar } from "../chat/chat-sidebar";
import { FilesSidebar } from "../files/files-sidebar";
import { useWorld } from "../world";
import { useBindings } from "../keyboard/keymap";
import { SettingsSidebar } from "../settings/settings-sidebar";
import { QuickStarts } from "../terminal/sidebar-footer";
import { useSidebarLayout } from "./sidebar-state";

export const Sidebar = () => {
  const matchRoute = useMatchRoute();
  if (matchRoute({ to: "/settings" }) !== false) return <SettingsSidebar />;
  if (matchRoute({ to: "/files" }) !== false || matchRoute({ to: "/file" }) !== false) return <FilesSidebar />;
  if (matchRoute({ to: "/apps" }) !== false || matchRoute({ to: "/app/$computerId/$appId" }) !== false)
    return <AppsShellSidebar />;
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
  const { height, setHeight, isOpen, toggle } = useSidebarLayout();
  const running = (computerId?: string) =>
    items.filter((item) => item.status === "working" && (computerId === undefined || item.computerId === computerId))
      .length;
  const allSessions = useRouterState({
    select: (state) =>
      state.location.pathname === "/computers" && Reflect.get(state.location.search, "view") === "work",
  });

  const places = (
    <div className="flex min-h-18 flex-col" style={{ height: height ?? "auto" }}>
      <ScrollArea label="Places">
        <div className="library-places flex flex-col px-sidebar-inset">
          <SidebarRow
            icon={<LayoutList />}
            label="All sessions"
            selected={allSessions}
            meta={items.length}
            render={
              <Link to="/computers" search={{ view: "work" }} activeOptions={{ exact: true, includeSearch: true }} />
            }
          />
          <SidebarSection
            label="Computers"
            count={world.computers.length}
            expanded={isOpen("computers")}
            onToggle={() => toggle("computers")}
            hint="⌥C"
            actions={
              <>
                <IconButton
                  label="All computers · ⌥0"
                  icon={<ArrowUpRight />}
                  onClick={() => void router.navigate({ to: "/computers", search: { view: "overview" } })}
                />
                <IconButton
                  label="Add computer · Enter"
                  icon={<Plus />}
                  onClick={() => void router.navigate({ to: "/computers/add" })}
                />
              </>
            }
          >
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
          </SidebarSection>
          <ProjectsSection expanded={isOpen("projects")} onToggle={() => toggle("projects")} />
          <SpacesSection expanded={isOpen("spaces")} onToggle={() => toggle("spaces")} />
        </div>
      </ScrollArea>
    </div>
  );

  return (
    <nav aria-label="Library" className="library-sidebar flex min-h-0 w-full flex-col pt-0.5 pb-1.5">
      <div className="shrink-0 px-sidebar-inset pb-1" data-finder-anchor="">
        <SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={() => setFinderOpen(true)} />
      </div>
      {places}
      <ResizeDivider label="Resize places" onCommit={setHeight} />
      <div className="library-tabs flex flex-1 flex-col">
        <ScrollArea key={scopeKey(scope)} label="Tabs">
          <div className="library-sessions px-sidebar-inset">
            <ScopedTabs items={items} />
          </div>
        </ScrollArea>
      </div>
      <div className="shrink-0 px-sidebar-inset">
        <QuickStarts />
      </div>
      <Finder />
    </nav>
  );
};
