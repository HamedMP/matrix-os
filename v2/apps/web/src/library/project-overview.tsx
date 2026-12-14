import { sessionsIn, spacesWith } from "@mos/client";
import type { Project } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { Card, Stat } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Link, useParams, useRouter } from "@tanstack/react-router";
import { FolderX, Layers, Trash2, X } from "lucide-react";

import { closePlace } from "../keyboard/places";
import { computerIcon, plural } from "../labels";
import { useDispatch, useWorld } from "../world";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { LibraryHeader } from "./library-header";

export const Gone = ({ noun, to }: { readonly noun: "project" | "Space"; readonly to: "/projects" | "/spaces" }) => (
  <EmptyState
    icon={<FolderX />}
    title={`This ${noun} is gone`}
    body={`It was deleted. If you deleted it just now, you can undo that from the ${noun === "project" ? "Projects" : "Spaces"} list.`}
    action={
      <Button variant="primary" size="md" nativeButton={false} render={<Link to={to} />}>
        {noun === "project" ? "All projects" : "All Spaces"}
      </Button>
    }
  />
);

const ProjectPage = ({ project }: { readonly project: Project }) => {
  const world = useWorld();
  const dispatch = useDispatch();
  const router = useRouter();
  const sessions = sessionsIn(world, project);
  const spaces = spacesWith(world, project);
  const count = (kind: "agent" | "terminal" | "chat") => sessions.filter((session) => session.kind === kind).length;
  const addable = world.spaces.filter((space) => !space.projectIds.includes(project.id));

  return (
    <div className="flex flex-col gap-5 px-6 pt-3 pb-8">
      <LibraryHeader
        item={project}
        noun="project"
        caption={plural(project.locations.length, "location")}
        onChange={(patch) => dispatch({ type: "updateProject", id: project.id, ...patch })}
        actions={
          <>
            <ActionMenu
              label="Add to Space"
              icon={<Layers />}
              heading="Spaces"
              empty={world.spaces.length === 0 ? "You have no Spaces yet." : "This project is in every Space."}
              actions={addable.map((space) => ({
                id: space.id,
                label: space.name,
                icon: libraryIcon(space),
                onSelect: () => dispatch({ type: "linkProject", spaceId: space.id, projectId: project.id }),
              }))}
            />
            <Button
              variant="ghost"
              size="md"
              onClick={() => {
                closePlace(`project:${project.id}`);
                dispatch({ type: "deleteProject", id: project.id });
                void router.navigate({ to: "/projects" });
              }}
            >
              <Trash2 />
              Delete
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Agents" value={count("agent")} />
        <Stat label="Terminals" value={count("terminal")} />
        <Stat label="Chats" value={count("chat")} />
        <Stat label="Checked out on" value={project.locations.length} />
      </div>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <Card title="Checkouts">
            {project.locations.map((location) => {
              const computer = world.computers.find((candidate) => candidate.id === location.computerId);
              if (!computer) return null;
              return (
                <ListRow
                  key={`${location.computerId}:${location.path}`}
                  icon={computerIcon(computer)}
                  label={computer.name}
                  description={[location.path, location.branch ?? "No branch yet"].join(" · ")}
                  render={<Link to="/computers/$computerId" params={{ computerId: computer.id }} />}
                />
              );
            })}
          </Card>
        </div>
        <aside className="flex flex-col gap-3 lg:w-side-column lg:shrink-0">
          <Card title="Spaces">
            {spaces.length === 0 ? (
              <p className="py-1 text-small text-muted-foreground">
                Not in a Space yet. Use Add to Space to group it with related work.
              </p>
            ) : (
              spaces.map((space) => (
                <ListRow
                  key={space.id}
                  icon={libraryIcon(space)}
                  label={space.name}
                  render={<Link to="/spaces/$spaceId" params={{ spaceId: space.id }} />}
                  actions={
                    <IconButton
                      size="sm"
                      label={`Remove from ${space.name}`}
                      icon={<X />}
                      onClick={() => dispatch({ type: "unlinkProject", spaceId: space.id, projectId: project.id })}
                    />
                  }
                />
              ))
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
};

export const ProjectOverview = () => {
  const { projectId } = useParams({ from: "/projects/$projectId" });
  const project = useWorld().projects.find((candidate) => candidate.id === projectId);
  return project ? <ProjectPage project={project} /> : <Gone noun="project" to="/projects" />;
};
