import { projectsIn, type WorldSnapshot } from "@mos/client";
import type { ComputerId, Space } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Select } from "@mos/ui/components/select";
import { Link, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { Folder, FolderPlus, House, MessageSquare, Pencil, SquareTerminal, Trash2, X } from "lucide-react";
import { useRef } from "react";

import { openNewChat } from "../chat/open";
import { runNewTerminal } from "../terminal/keys";

import { computerIcon } from "../labels";
import { useDispatch, useWorld } from "../world";
import { projectSummary, spaceSummary } from "./describe";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { PlaceOverview } from "./place-overview";
import { Gone } from "./gone";

const homeFolder = "~";

const StartIn = ({ world, space }: { readonly world: WorldSnapshot; readonly space: Space }) => {
  const dispatch = useDispatch();
  const fallback = world.computers.find((computer) => computer.isThisComputer) ?? world.computers[0];
  const computerId = space.startIn?.computerId ?? fallback?.id;
  if (!computerId) return null;
  const folders = [
    { value: homeFolder, label: "Home (~)", icon: <House /> },
    ...projectsIn(world, space).flatMap((project) =>
      project.locations
        .filter((location) => location.computerId === computerId)
        .map((location) => ({ value: location.path, label: project.name, icon: <Folder /> })),
    ),
  ].filter((folder, index, all) => all.findIndex((other) => other.value === folder.value) === index);
  const path = folders.some((folder) => folder.value === space.startIn?.path)
    ? (space.startIn?.path ?? homeFolder)
    : homeFolder;
  const setStart = (next: { computerId: ComputerId; path: string }) => {
    const known =
      next.path === homeFolder ||
      projectsIn(world, space).some((project) =>
        project.locations.some((location) => location.computerId === next.computerId && location.path === next.path),
      );
    dispatch({
      type: "updateSpace",
      id: space.id,
      startIn: { computerId: next.computerId, path: known ? next.path : homeFolder },
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
      <span>Start new sessions in</span>
      <Select
        label="Folder"
        hideLabel
        variant="chip"
        options={folders}
        value={path}
        onValueChange={(next) => setStart({ computerId, path: next })}
      />
      <span>on</span>
      <Select
        label="Computer"
        hideLabel
        variant="chip"
        options={world.computers.map((computer) => ({
          value: computer.id,
          label: computer.name,
          icon: computerIcon(computer),
        }))}
        value={computerId}
        onValueChange={(next) => setStart({ computerId: next, path })}
      />
    </div>
  );
};

const SpacePage = ({ space }: { readonly space: Space }) => {
  const world = useWorld();
  const router = useRouter();
  const dispatch = useDispatch();
  const actions = useLibraryActions();
  const { view } = useSearch({ from: "/spaces/$spaceId" });
  const navigate = useNavigate({ from: "/spaces/$spaceId" });
  const pencil = useRef<HTMLSpanElement>(null);
  const projects = projectsIn(world, space);
  const addProject = (
    <ActionMenu
      label="Add project"
      icon={<FolderPlus />}
      heading="Projects"
      empty={world.projects.length === 0 ? "You have no projects yet." : "Every project is already here."}
      actions={world.projects
        .filter((project) => !space.projectIds.includes(project.id))
        .map((project) => ({
          id: project.id,
          label: project.name,
          icon: libraryIcon(project),
          onSelect: () => dispatch({ type: "linkProject", spaceId: space.id, projectId: project.id }),
        }))}
    />
  );

  return (
    <>
      <PlaceOverview
        scope={{ kind: "space", spaceId: space.id }}
        view={view}
        onView={(next) => void navigate({ search: { view: next } })}
        header={{
          icon: libraryIcon(space, "lg"),
          title: (
            <>
              <h1 className="truncate text-title">{space.name}</h1>
              <span ref={pencil} className="flex">
                <IconButton
                  size="sm"
                  label="Edit Space"
                  icon={<Pencil />}
                  onClick={() => {
                    if (pencil.current) actions.edit({ kind: "space", id: space.id }, pencil.current);
                  }}
                />
              </span>
            </>
          ),
          caption: spaceSummary(world, space),
          actions: (
            <>
              <IconButton
                label="Delete Space…"
                icon={<Trash2 />}
                onClick={() => actions.remove({ kind: "space", id: space.id })}
              />
              {addProject}
              <Button title="New chat · ⌘N" onClick={() => openNewChat(router, world)}>
                <MessageSquare />
                New chat
              </Button>
              <Button variant="primary" title="New terminal · ⌘T" onClick={() => runNewTerminal(router, world)}>
                <SquareTerminal />
                New terminal
              </Button>
            </>
          ),
        }}
        lead={<StartIn world={world} space={space} />}
        pages={{
          projects: (
            <Card title="Projects">
              {projects.length === 0 ? (
                <EmptyState
                  size="card"
                  icon={<FolderPlus />}
                  title="No projects in this Space"
                  body="Add the projects this work touches. Their computers and checkouts show up here."
                  action={addProject}
                />
              ) : (
                projects.map((project) => (
                  <ListRow
                    key={project.id}
                    icon={libraryIcon(project)}
                    label={project.name}
                    description={projectSummary(world, project)}
                    render={<Link to="/projects/$projectId" params={{ projectId: project.id }} />}
                    actions={
                      <IconButton
                        size="sm"
                        label={`Remove ${project.name} from this Space`}
                        icon={<X />}
                        onClick={() => dispatch({ type: "unlinkProject", spaceId: space.id, projectId: project.id })}
                      />
                    }
                  />
                ))
              )}
            </Card>
          ),
        }}
      />
      {actions.ui}
    </>
  );
};

export const SpaceOverview = () => {
  const { spaceId } = useParams({ from: "/spaces/$spaceId" });
  const space = useWorld().spaces.find((candidate) => candidate.id === spaceId);
  return space ? <SpacePage space={space} /> : <Gone noun="Space" to="/spaces" />;
};
