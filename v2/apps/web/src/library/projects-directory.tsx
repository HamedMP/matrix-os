import { Button } from "@mos/ui/components/button";
import { Select } from "@mos/ui/components/select";
import { TextField } from "@mos/ui/components/text-field";
import { Link } from "@tanstack/react-router";
import { ArrowDownUp, Folders, Plus, Search } from "lucide-react";
import { useState } from "react";

import { useDispatch, useWorld } from "../world";
import { projectCheckouts, sessionCounts } from "./describe";
import { Directory, Entry, useDismissable } from "./directory";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { useAllItems } from "./live";

const sortOptions = [
  { value: "default", label: "Default order" },
  { value: "name", label: "Name" },
  { value: "sessions", label: "Most sessions" },
  { value: "working", label: "Most working" },
  { value: "attention", label: "Needs you" },
] as const;
type Order = (typeof sortOptions)[number]["value"];

export const ProjectsDirectory = () => {
  const world = useWorld();
  const items = Map.groupBy(useAllItems(), (item) => item.projectId);
  const dispatch = useDispatch();
  const actions = useLibraryActions();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Order>("default");
  const [lastDeleted, dismiss] = useDismissable(world.lastDeleted);
  const deleted =
    lastDeleted?.kind === "project" ? { index: lastDeleted.index, name: lastDeleted.project.name } : undefined;
  const newProject = (
    <Button variant="primary" size="md" nativeButton={false} render={<Link to="/projects/new" />}>
      <Plus />
      New project
    </Button>
  );
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = world.projects
    .map((project) => ({
      project,
      detail: projectCheckouts(world, project),
      counts: sessionCounts(items.get(project.id) ?? [], "session"),
    }))
    .filter(({ project, detail }) => words.every((word) => `${project.name} ${detail}`.toLowerCase().includes(word)));
  const sortBy = sort === "sessions" ? 0 : sort === "working" ? 1 : 2;
  const ordered =
    sort === "default"
      ? results
      : results.toSorted((a, b) =>
          sort === "name"
            ? a.project.name.localeCompare(b.project.name)
            : b.counts[sortBy].value - a.counts[sortBy].value,
        );
  return (
    <Directory
      title="Projects"
      columns={["Name", "Checkouts", "Sessions", "Working", "Needs you"]}
      total={world.projects.length}
      deleted={deleted}
      onUndo={() => dispatch({ type: "undoDelete" })}
      onDismiss={dismiss}
      create={newProject}
      tools={
        world.projects.length ? (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                label="Find projects"
                hideLabel
                icon={<Search />}
                placeholder="Find projects…"
                value={query}
                onValueChange={setQuery}
              />
            </div>
            <Select
              label="Sort projects"
              hideLabel
              variant="chip"
              value={sort}
              onValueChange={setSort}
              options={sortOptions.map((option) => ({ ...option, icon: <ArrowDownUp /> }))}
            />
          </div>
        ) : null
      }
      emptyResults={
        <p className="px-3 py-8 text-center text-small text-muted-foreground">No projects match your search.</p>
      }
      empty={
        <EmptyState
          icon={<Folders />}
          title="No projects yet"
          body="A project is a folder you work in, on one or more of your computers. Its agents, chats and terminals gather here."
          action={newProject}
        />
      }
      rows={ordered.map(({ project, detail, counts }) => ({
        key: project.id,
        node: (
          <Entry
            onEdit={(anchor) => actions.edit({ kind: "project", id: project.id }, anchor)}
            onDelete={() => actions.remove({ kind: "project", id: project.id })}
            row={{
              icon: libraryIcon(project),
              label: project.name,
              detail,
              counts,
              render: <Link to="/projects/$projectId" params={{ projectId: project.id }} />,
            }}
          />
        ),
      }))}
    >
      {actions.ui}
    </Directory>
  );
};
