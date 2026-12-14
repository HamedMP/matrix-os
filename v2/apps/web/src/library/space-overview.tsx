import { computersIn, projectsIn, type WorldSnapshot } from "@mos/client";
import type { ComputerId, Space } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { Card, Stat } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Select } from "@mos/ui/components/select";
import { Link, useParams, useRouter } from "@tanstack/react-router";
import { Folder, FolderPlus, House, Trash2, X } from "lucide-react";

import { closePlace } from "../keyboard/places";
import { computerIcon } from "../labels";
import { useDispatch, useWorld } from "../world";
import { projectSummary, spaceSummary } from "./describe";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { LibraryHeader } from "./library-header";
import { Gone } from "./project-overview";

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
  const dispatch = useDispatch();
  const router = useRouter();
  const projects = projectsIn(world, space);
  const computers = computersIn(world, space);
  const agents = world.sessions.filter((session) => space.sessionIds.includes(session.id) && session.kind === "agent");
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
    <div className="flex flex-col gap-5 px-6 pt-3 pb-8">
      <LibraryHeader
        item={space}
        noun="Space"
        caption={spaceSummary(world, space)}
        onChange={(patch) => dispatch({ type: "updateSpace", id: space.id, ...patch })}
        actions={
          <>
            {addProject}
            <Button
              variant="ghost"
              size="md"
              onClick={() => {
                closePlace(`space:${space.id}`);
                dispatch({ type: "deleteSpace", id: space.id });
                void router.navigate({ to: "/spaces" });
              }}
            >
              <Trash2 />
              Delete
            </Button>
          </>
        }
      />
      <StartIn world={world} space={space} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Saved tabs" value={space.sessionIds.length} />
        <Stat label="Agents" value={agents.length} />
        <Stat label="Projects" value={projects.length} />
        <Stat label="Computers" value={computers.length} />
      </div>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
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
        </div>
        <aside className="flex flex-col gap-3 lg:w-side-column lg:shrink-0">
          <Card title="Computers">
            {computers.length === 0 ? (
              <p className="py-1 text-small text-muted-foreground">
                Computers show up here once a project is in this Space.
              </p>
            ) : (
              computers.map((computer) => (
                <ListRow
                  key={computer.id}
                  icon={computerIcon(computer)}
                  label={computer.name}
                  render={<Link to="/computers/$computerId" params={{ computerId: computer.id }} />}
                />
              ))
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
};

export const SpaceOverview = () => {
  const { spaceId } = useParams({ from: "/spaces/$spaceId" });
  const space = useWorld().spaces.find((candidate) => candidate.id === spaceId);
  return space ? <SpacePage space={space} /> : <Gone noun="Space" to="/spaces" />;
};
