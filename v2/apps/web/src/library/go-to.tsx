import { sessionsIn } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { Dialog } from "@mos/ui/components/dialog";
import { ListRow } from "@mos/ui/components/list-row";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { TextField } from "@mos/ui/components/text-field";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRight, Plus, Search } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { goToPlace } from "../keyboard/navigation";
import type { Place } from "../keyboard/places";
import { computerIcon, computerMeta } from "../labels";
import { useWorld } from "../world";
import { matches } from "./describe";
import { libraryIcon } from "./icons";

type Tab = "computers" | "projects" | "spaces";
type Entry = {
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly meta: string;
  readonly place: Place;
};

const listeners = new Set<() => void>();
let open = false;

export const setGoToOpen = (next: boolean) => {
  open = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const tabs = [
  { value: "computers", label: "Computers" },
  { value: "projects", label: "Projects" },
  { value: "spaces", label: "Spaces" },
] as const;

const nouns = { computers: "computers", projects: "projects", spaces: "Spaces" } as const;

const GoToList = () => {
  const world = useWorld();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("projects");
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);

  const all: readonly Entry[] =
    tab === "computers"
      ? world.computers.map((computer) => ({
          key: computer.id,
          icon: computerIcon(computer),
          label: computer.name,
          meta: computerMeta(computer),
          place: { kind: "computer", computerId: computer.id },
        }))
      : tab === "projects"
        ? world.projects.map((project) => {
            const count = sessionsIn(world, project).length;
            return {
              key: project.id,
              icon: libraryIcon(project),
              label: project.name,
              meta: count > 0 ? String(count) : "",
              place: { kind: "project", projectId: project.id },
            };
          })
        : world.spaces.map((space) => ({
            key: space.id,
            icon: libraryIcon(space),
            label: space.name,
            meta: space.sessionIds.length > 0 ? String(space.sessionIds.length) : "",
            place: { kind: "space", spaceId: space.id },
          }));
  const entries = all.filter((entry) => matches(entry.label, query));
  const active = Math.min(highlight, Math.max(entries.length - 1, 0));

  const go = (place: Place) => {
    setGoToOpen(false);
    void goToPlace(router, place);
  };

  return (
    <div className="flex flex-col gap-3 text-body">
      <SegmentedControl
        label="Kind"
        segments={tabs}
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          setHighlight(0);
        }}
      />
      <TextField
        label={`Find ${nouns[tab]}`}
        hideLabel
        icon={<Search />}
        placeholder={`Find ${nouns[tab]}…`}
        value={query}
        autoFocus
        maxLength={80}
        onValueChange={(next) => {
          setQuery(next);
          setHighlight(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setHighlight(Math.min(Math.max(active + step, 0), Math.max(entries.length - 1, 0)));
          } else if (event.key === "Enter") {
            const entry = entries[active];
            if (entry) go(entry.place);
          }
        }}
      />
      {tab === "computers" ? null : (
        <div className="flex items-center justify-between border-b border-border pb-2">
          <Button variant="ghost" onClick={() => go({ kind: tab === "projects" ? "new-project" : "new-space" })}>
            <Plus />
            {tab === "projects" ? "New project" : "New Space"}
          </Button>
          <Button variant="ghost" onClick={() => go({ kind: tab })}>
            {tab === "projects" ? "Manage all projects" : "Manage all Spaces"}
            <ArrowUpRight />
          </Button>
        </div>
      )}
      <div role="listbox" aria-label={nouns[tab]} className="flex min-h-40 flex-col gap-0.5">
        {entries.length === 0 ? (
          <p className="px-2 py-6 text-center text-muted-foreground">
            {all.length === 0 ? `No ${nouns[tab]} yet.` : `No ${nouns[tab]} match “${query.trim()}”.`}
          </p>
        ) : (
          entries.map((entry, index) => (
            <ListRow
              key={entry.key}
              role="option"
              aria-selected={index === active}
              highlighted={index === active}
              icon={entry.icon}
              label={entry.label}
              meta={entry.meta}
              tabIndex={-1}
              onPointerMove={() => setHighlight(index)}
              onClick={() => go(entry.place)}
            />
          ))
        )}
      </div>
    </div>
  );
};

export const GoTo = () => {
  const isOpen = useSyncExternalStore(subscribe, () => open);
  return (
    <Dialog open={isOpen} onOpenChange={setGoToOpen} title="Go to">
      <GoToList />
    </Dialog>
  );
};
