import type { Computer } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { ListRow } from "@mos/ui/components/list-row";
import { PageTabs } from "@mos/ui/components/page-tabs";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { plural } from "../labels";
import { useWorld } from "../world";
import { isRunning, itemInScope, needsAttention, openItem, useAllItems, type LiveItem } from "./live";
import { pageFor, pagesOf, type PlaceKind, type View } from "./place-pages";
import {
  AccountRows,
  byUrgency,
  ComputerRows,
  ItemList,
  PanelCard,
  ProjectRows,
  Quiet,
  SpaceRows,
  ViewLink,
} from "./place-lists";
import { setScope, type Scope } from "./scope";
import { placeContents } from "./place-contents";
import { SessionBrowser } from "./session-browser";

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

type Metric = { readonly label: string; readonly value: number; readonly view: View; readonly filter?: Filter };

const MetricCard = ({ metric, onOpen }: { readonly metric: Metric; readonly onOpen: () => void }) => (
  <ViewLink
    view={metric.view}
    onClick={onOpen}
    className="flex flex-col h-15 gap-1.5 rounded-lg border border-border bg-card px-3.5 pt-3 text-left outline-none transition-colors duration-(--duration-press) hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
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
  readonly notice?: ReactNode;
};

/** The overview of a place (all computers, a computer, a project or a Space), ported from the prototype. */
export const PlaceOverview = ({
  scope,
  view,
  onView,
  header,
  lead,
  pages,
  side,
  footer,
  notice,
}: PlaceOverviewProps) => {
  const world = useWorld();
  const router = useRouter();
  const everything = useAllItems();
  const [filter, setFilter] = useState<Filter>("all");
  useEffect(() => {
    if (scope.kind !== "all" || view !== "work") setScope(scope);
  });

  const kind: PlaceKind = scope.kind;
  const page = pageFor(kind, view);
  const items = everything.filter((item) => itemInScope(world, scope, item));
  const { computers, projects, spaces } = placeContents(world, scope, items);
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
  const live = items.slice(0, 8);
  const resume = items.find((item) => item.status === "needs-you") ?? items[0];
  const mainTitle = kind === "space" ? "Saved tabs" : kind === "project" ? "Recent work" : "Live now";
  const emptyMain =
    kind === "space"
      ? "No saved tabs yet. Start a chat in this Space to see it here."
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
          <ProjectRows projects={projects} items={items} computer={undefined} fromSavedTabs />
        </PanelCard>
        <PanelCard title="Resume">
          {resume ? (
            <ListRow icon={resume.mark} label={resume.title} onClick={() => openItem(router, resume)} />
          ) : (
            <Quiet>No saved sessions to resume yet.</Quiet>
          )}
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

  if (kind === "all" && page === "work") return <SessionBrowser world={world} items={items} />;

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
          <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                {metrics.map((metric) => (
                  <MetricCard key={metric.label} metric={metric} onOpen={() => setFilter(metric.filter ?? "all")} />
                ))}
              </div>
              <PanelCard title={mainTitle} jump={{ label: "View all", view: workView, onJump: () => setFilter("all") }}>
                <ItemList items={live} world={world} group={group} showComputer={showComputer} empty={emptyMain} />
              </PanelCard>
            </div>
            <aside className="flex flex-col gap-4 xl:w-side-column xl:shrink-0">
              {sideCards}
              {side}
            </aside>
          </div>
        );
    }
  })();

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto">
      <header className="flex flex-col gap-3.5 border-b border-border px-6 pt-4">
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${kind === "project" ? "min-h-8" : "min-h-7"}`}>
          <span className="flex min-w-0 items-center gap-2.5 [&>svg]:size-5 [&>svg]:shrink-0">
            {header.icon}
            {header.title}
          </span>
          <span className="truncate text-small text-muted-foreground tabular-nums">
            {kind === "space"
              ? `${plural(projects.length, "project")} · ${plural(computers.length, "computer")}`
              : header.caption}
          </span>
          <span className="flex-1" />
          <span className="flex items-center gap-2">{header.actions}</span>
        </div>
        <PageTabs tabs={pagesOf[kind]} value={page} onValueChange={onView} />
      </header>
      <div className="flex flex-col gap-4 px-6 pt-6 pb-8">
        {notice}
        {page === "overview" ? lead : null}
        {body}
        {footer}
      </div>
    </div>
  );
};
