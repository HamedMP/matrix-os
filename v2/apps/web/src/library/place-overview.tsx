import { computersIn, projectsIn, projectsOn, spacesWith, type WorldSnapshot } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { PageTabs } from "@mos/ui/components/page-tabs";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { useEffect, useState, type ReactNode } from "react";

import { useWorld } from "../world";
import { isRunning, itemInScope, needsAttention, useAllItems, type LiveItem } from "./live";
import { pageFor, pagesOf, type PlaceKind, type View } from "./place-pages";
import {
  AccountRows,
  byUrgency,
  ComputerRows,
  ItemList,
  PanelCard,
  ProjectRows,
  SpaceRows,
  ViewLink,
} from "./place-lists";
import { setScope, type Scope } from "./scope";

type Filter = "all" | "agents" | "terminals" | "chats" | "running" | "attention";

const filters: readonly { readonly value: Filter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "agents", label: "Agents" },
  { value: "terminals", label: "Terminals" },
  { value: "chats", label: "Chats" },
  { value: "running", label: "Running" },
  { value: "attention", label: "Needs attention" },
];

const passes = (filter: Filter, item: LiveItem) => {
  switch (filter) {
    case "all":
      return true;
    case "agents":
      return item.kind === "agent";
    case "terminals":
      return item.kind === "terminal";
    case "chats":
      return item.kind === "chat";
    case "running":
      return isRunning(item);
    case "attention":
      return needsAttention(item);
  }
};

const unique = <T extends { readonly id: string }>(list: readonly T[]) =>
  list.filter((entry, index) => list.findIndex((other) => other.id === entry.id) === index);

/** What a place contains: its sessions, and the computers, projects and Spaces they touch. */
const contents = (world: WorldSnapshot, scope: Scope, items: readonly LiveItem[]) => {
  const withItems = <T extends { readonly id: string }>(all: readonly T[], ids: readonly (string | null)[]) =>
    all.filter((entry) => ids.includes(entry.id));
  const itemComputers = withItems(
    world.computers,
    items.map((item) => item.computerId),
  );
  const itemProjects = withItems(
    world.projects,
    items.map((item) => item.projectId),
  );
  const itemSpaces = world.spaces.filter((space) => items.some((item) => item.spaceIds.includes(space.id)));
  switch (scope.kind) {
    case "all":
      return { computers: world.computers, projects: world.projects, spaces: world.spaces };
    case "computer":
      return {
        computers: world.computers.filter((computer) => computer.id === scope.computerId),
        projects: projectsOn(world, scope.computerId),
        spaces: world.spaces.filter(
          (space) =>
            space.startIn?.computerId === scope.computerId ||
            computersIn(world, space).some((computer) => computer.id === scope.computerId),
        ),
      };
    case "project": {
      const project = world.projects.find((candidate) => candidate.id === scope.projectId);
      const located = world.computers.filter((computer) =>
        project?.locations.some((location) => location.computerId === computer.id),
      );
      return {
        computers: unique([...located, ...itemComputers]),
        projects: project ? [project] : [],
        spaces: unique([...(project ? spacesWith(world, project) : []), ...itemSpaces]),
      };
    }
    case "space": {
      const space = world.spaces.find((candidate) => candidate.id === scope.spaceId);
      return {
        computers: unique([...(space ? computersIn(world, space) : []), ...itemComputers]),
        projects: unique([...(space ? projectsIn(world, space) : []), ...itemProjects]),
        spaces: space ? [space] : [],
      };
    }
  }
};

type Metric = { readonly label: string; readonly value: number; readonly view: View; readonly filter?: Filter };

const MetricCard = ({ metric, onOpen }: { readonly metric: Metric; readonly onOpen: () => void }) => (
  <ViewLink
    view={metric.view}
    onClick={onOpen}
    className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3.5 py-3 text-left outline-none transition-colors duration-(--duration-press) hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
  >
    <span className="text-small text-muted-foreground">{metric.label}</span>
    <span className="text-title tabular-nums">{metric.value}</span>
  </ViewLink>
);

type PlaceHeader = {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly caption: string;
  readonly actions: ReactNode;
};

type PlaceOverviewProps = {
  readonly scope: Scope;
  readonly view: View | undefined;
  readonly onView: (view: View) => void;
  readonly header: PlaceHeader;
  /** Shown above the page body, e.g. where new sessions start in a Space. */
  readonly lead?: ReactNode;
  /** Pages only this kind of place has, e.g. a project's checkouts. */
  readonly pages?: Partial<Record<View, ReactNode>>;
  /** Extra side cards after the standard ones. */
  readonly side?: ReactNode;
  readonly footer?: ReactNode;
};

/** The overview of a place (all computers, a computer, a project or a Space), ported from the prototype. */
export const PlaceOverview = ({ scope, view, onView, header, lead, pages, side, footer }: PlaceOverviewProps) => {
  const world = useWorld();
  const everything = useAllItems();
  const [filter, setFilter] = useState<Filter>("all");
  useEffect(() => {
    setScope(scope);
  });

  const kind: PlaceKind = scope.kind;
  const page = pageFor(kind, view);
  const items = everything.filter((item) => itemInScope(world, scope, item));
  const { computers, projects, spaces } = contents(world, scope, items);
  const agents = items.filter((item) => item.kind === "agent");
  const running = items.filter(isRunning);
  const attention = items.filter(needsAttention);
  const workView: View = kind === "space" ? "tabs" : "work";
  const thisComputer: Computer | undefined =
    scope.kind === "computer" ? world.computers.find((computer) => computer.id === scope.computerId) : undefined;

  const metrics: readonly Metric[] =
    kind === "project"
      ? [
          {
            label: "Agents running",
            value: running.filter((item) => item.kind === "agent").length,
            view: "work",
            filter: "running",
          },
          {
            label: "Terminals",
            value: items.filter((item) => item.kind === "terminal").length,
            view: "work",
            filter: "terminals",
          },
          { label: "Chats", value: items.filter((item) => item.kind === "chat").length, view: "work", filter: "chats" },
          { label: "Checked out on", value: computers.length, view: "checkouts" },
        ]
      : kind === "space"
        ? [
            { label: "Saved tabs", value: items.length, view: "tabs" },
            {
              label: "Agents running",
              value: running.filter((item) => item.kind === "agent").length,
              view: "tabs",
              filter: "running",
            },
            { label: "Projects", value: projects.length, view: "projects" },
            { label: "Computers", value: computers.length, view: "computers" },
          ]
        : [
            { label: "Agents running", value: agents.filter(isRunning).length, view: "work", filter: "running" },
            { label: "Needs attention", value: attention.length, view: "work", filter: "attention" },
            { label: "Project folders", value: projects.length, view: "projects" },
            { label: "Spaces", value: spaces.length, view: "spaces" },
          ];

  const group = kind === "space" ? "none" : kind === "project" ? "computer" : "project";
  const showComputer = kind === "all" || kind === "space";
  const live = byUrgency(items.filter((item) => item.tab !== undefined || item.status !== "done")).slice(0, 8);
  const mainTitle = kind === "space" ? "Saved tabs" : kind === "project" ? "Recent work" : "Live now";
  const emptyMain =
    kind === "space"
      ? "No tabs here yet. Open a terminal or chat while this Space is selected and it lands here."
      : kind === "project"
        ? "Nothing has run in this project yet. Start a terminal or chat in it."
        : "Nothing running. Terminals, chats and agents you start show up here and keep running when you close the window.";

  const sideCards =
    kind === "project" ? null : kind === "space" ? (
      <>
        <PanelCard title="Computers" jump={{ label: "Computers", view: "computers" }}>
          <ComputerRows computers={computers} items={items} />
        </PanelCard>
        <PanelCard title="Projects" jump={{ label: "Projects", view: "projects" }}>
          <ProjectRows projects={projects} items={items} computer={undefined} />
        </PanelCard>
      </>
    ) : (
      <>
        <PanelCard title="Spaces" jump={{ label: "Spaces", view: "spaces" }}>
          <SpaceRows spaces={spaces.slice(0, 5)} world={world} />
        </PanelCard>
        <PanelCard title="Projects" jump={{ label: "Projects", view: "projects" }}>
          <ProjectRows projects={projects.slice(0, 5)} items={items} computer={thisComputer} />
        </PanelCard>
        <PanelCard title="AI accounts" jump={{ label: "AI accounts", view: "accounts" }}>
          <AccountRows accounts={world.accounts} />
        </PanelCard>
      </>
    );

  const body = (() => {
    const custom = pages?.[page];
    if (custom) return custom;
    switch (page) {
      case "work":
      case "tabs":
        return (
          <div className="flex flex-col gap-3">
            <div className="w-fit max-w-full">
              <SegmentedControl label="Show" segments={filters} value={filter} onValueChange={setFilter} />
            </div>
            <Card>
              <ItemList
                items={byUrgency(items.filter((item) => passes(filter, item)))}
                world={world}
                group={group}
                showComputer={showComputer}
                empty="Nothing matches this view."
              />
            </Card>
          </div>
        );
      case "projects":
        return (
          <Card title="Projects">
            <ProjectRows projects={projects} items={items} computer={thisComputer} />
          </Card>
        );
      case "spaces":
        return (
          <Card title="Spaces">
            <SpaceRows spaces={spaces} world={world} />
          </Card>
        );
      case "computers":
        return (
          <Card title="Computers">
            <ComputerRows computers={computers} items={items} />
          </Card>
        );
      case "accounts":
        return (
          <Card title="AI accounts">
            <AccountRows accounts={world.accounts} />
          </Card>
        );
      default:
        return (
          <div className="flex flex-col gap-4.5 xl:flex-row xl:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                {metrics.map((metric) => (
                  <MetricCard key={metric.label} metric={metric} onOpen={() => setFilter(metric.filter ?? "all")} />
                ))}
              </div>
              <PanelCard title={mainTitle} jump={{ label: "View all", view: workView, onJump: () => setFilter("all") }}>
                <ItemList items={live} world={world} group={group} showComputer={showComputer} empty={emptyMain} />
              </PanelCard>
            </div>
            <aside className="flex flex-col gap-3 xl:w-side-column xl:shrink-0">
              {sideCards}
              {side}
            </aside>
          </div>
        );
    }
  })();

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto">
      <header className="flex flex-col gap-3 px-6 pt-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="flex min-w-0 items-center gap-2.5 [&>svg]:size-5 [&>svg]:shrink-0">
            {header.icon}
            {header.title}
          </span>
          <span className="truncate text-small text-muted-foreground tabular-nums">{header.caption}</span>
          <span className="flex-1" />
          <span className="flex items-center gap-2">{header.actions}</span>
        </div>
        <PageTabs tabs={pagesOf[kind]} value={page} onValueChange={onView} />
      </header>
      <div className="flex flex-col gap-4 px-6 pt-5 pb-8">
        {lead}
        {body}
        {footer}
      </div>
    </div>
  );
};
