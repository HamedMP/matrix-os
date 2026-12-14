import { spacesWith } from "@mos/client";
import type { Project } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { Folder, GitBranch, Layers, MessageSquare, Pencil, SquareTerminal, Trash2 } from "lucide-react";
import { useRef } from "react";

import { openNewChat } from "../chat/open";
import { computerIcon, computerMeta, plural } from "../labels";
import { workspaceKeyOf } from "../terminal/actions";
import { runNewTerminal } from "../terminal/keys";
import { openTab } from "../terminal/store";
import { useDispatch, useWorld } from "../world";
import { projectSummary, spaceSummary } from "./describe";
import { Gone } from "./gone";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { useAllItems } from "./live";
import { linkTo, PanelCard, Quiet, ResourceRow } from "./place-lists";
import { PlaceOverview } from "./place-overview";

const Checkouts = ({ project }: { readonly project: Project }) => {
  const world = useWorld();
  const router = useRouter();
  const items = useAllItems().filter((item) => item.projectId === project.id);
  const computers = world.computers.filter((computer) =>
    project.locations.some((location) => location.computerId === computer.id),
  );
  return computers.map((computer) => {
    const online = computer.isThisComputer || computer.reachability === "online";
    return (
      <Card key={computer.id} title={computer.name}>
        {project.locations
          .filter((location) => location.computerId === computer.id)
          .map((location) => {
            const count = items.filter((item) => item.computerId === computer.id).length;
            return (
              <div
                key={location.path}
                className="flex min-h-12 items-center gap-2.5 border-t border-border px-2 first:border-t-0"
              >
                <Folder aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2 text-body">
                    Project root
                    {location.branch ? (
                      <span className="flex items-center gap-1 text-small text-muted-foreground [&>svg]:size-3.5">
                        <GitBranch aria-hidden="true" />
                        {location.branch}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate text-caption text-muted-foreground">{location.path}</span>
                </span>
                <span className="text-small text-muted-foreground tabular-nums">
                  {online ? plural(count, "session") : computerMeta(computer)}
                </span>
                {online ? (
                  <IconButton
                    size="sm"
                    label={`New terminal in ${location.path}`}
                    icon={<SquareTerminal />}
                    onClick={() => {
                      openTab(workspaceKeyOf(computer.id), {
                        id: `pane-${crypto.randomUUID()}`,
                        sessionId: null,
                        title: "",
                        cwd: location.path,
                      });
                      void router.navigate({ to: "/computers/$computerId", params: { computerId: computer.id } });
                    }}
                  />
                ) : null}
              </div>
            );
          })}
      </Card>
    );
  });
};

const ProjectPage = ({ project }: { readonly project: Project }) => {
  const world = useWorld();
  const router = useRouter();
  const dispatch = useDispatch();
  const actions = useLibraryActions();
  const { view } = useSearch({ from: "/projects/$projectId" });
  const navigate = useNavigate({ from: "/projects/$projectId" });
  const pencil = useRef<HTMLSpanElement>(null);
  const addable = world.spaces.filter((space) => !space.projectIds.includes(project.id));
  const spaces = spacesWith(world, project);

  return (
    <>
      <PlaceOverview
        scope={{ kind: "project", projectId: project.id }}
        view={view}
        onView={(next) => void navigate({ search: { view: next } })}
        header={{
          icon: libraryIcon(project, "lg"),
          title: (
            <>
              <h1 className="truncate text-title">{project.name}</h1>
              <span ref={pencil} className="flex">
                <IconButton
                  size="sm"
                  label="Edit project"
                  icon={<Pencil />}
                  onClick={() => {
                    if (pencil.current) actions.edit({ kind: "project", id: project.id }, pencil.current);
                  }}
                />
              </span>
            </>
          ),
          caption: projectSummary(world, project),
          actions: (
            <>
              <IconButton
                label="Delete project…"
                icon={<Trash2 />}
                onClick={() => actions.remove({ kind: "project", id: project.id })}
              />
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
        pages={{ checkouts: <Checkouts project={project} /> }}
        side={
          <>
            <PanelCard title="Checkouts" jump={{ label: "Checkouts", view: "checkouts" }}>
              {project.locations.map((location) => {
                const computer = world.computers.find((candidate) => candidate.id === location.computerId);
                if (!computer) return null;
                return (
                  <ResourceRow
                    key={`${location.computerId}:${location.path}`}
                    icon={computerIcon(computer)}
                    label={computer.name}
                    detail={[location.branch ?? "No branch yet", location.path].join(" · ")}
                    link={linkTo({ kind: "computer", computer })}
                  />
                );
              })}
            </PanelCard>
            <PanelCard title="Spaces">
              {spaces.length === 0 ? (
                <Quiet>Not in a Space yet. Use Add to Space to group it with related work.</Quiet>
              ) : (
                spaces.map((space) => (
                  <ResourceRow
                    key={space.id}
                    icon={libraryIcon(space)}
                    label={space.name}
                    detail={spaceSummary(world, space)}
                    link={{ to: "/spaces/$spaceId", params: { spaceId: space.id } }}
                  />
                ))
              )}
            </PanelCard>
          </>
        }
      />
      {actions.ui}
    </>
  );
};

export const ProjectOverview = () => {
  const { projectId } = useParams({ from: "/projects/$projectId" });
  const project = useWorld().projects.find((candidate) => candidate.id === projectId);
  return project ? <ProjectPage project={project} /> : <Gone noun="project" to="/projects" />;
};
