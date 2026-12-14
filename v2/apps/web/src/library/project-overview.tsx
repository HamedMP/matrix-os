import { isLiveSpaceId, spacesWith } from "@mos/client";
import type { Project } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { Layers, MessageSquare, SquareTerminal, Trash2 } from "lucide-react";

import { openNewChat } from "../chat/open";
import { computerIcon, plural } from "../labels";
import { runNewTerminal } from "../terminal/keys";
import { useWorld } from "../world";
import { projectSummary } from "./describe";
import { Gone } from "./gone";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { linkTo, PanelCard, ResourceRow, SpaceRows } from "./place-lists";
import { PlaceOverview } from "./place-overview";
import { PlaceName } from "./place-rename";

import { Checkouts } from "./checkouts";
import { ProjectDocs } from "./project-docs";
import { useSavePlace } from "./save-place";

const ProjectPage = ({ project }: { readonly project: Project }) => {
  const world = useWorld();
  const router = useRouter();
  const save = useSavePlace();
  const actions = useLibraryActions();
  const { view } = useSearch({ from: "/projects/$projectId" });
  const navigate = useNavigate({ from: "/projects/$projectId" });
  const addable = world.spaces.filter((space) => !isLiveSpaceId(space.id) && !space.projectIds.includes(project.id));
  const spaces = spacesWith(world, project);

  return (
    <>
      <PlaceOverview
        scope={{ kind: "project", projectId: project.id }}
        view={view}
        onView={(next) => void navigate({ search: { view: next } })}
        header={{
          icon: libraryIcon(project, "lg"),
          title: <PlaceName key={project.id} target={{ kind: "project", item: project }} />,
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
                empty="No other Spaces are available."
                actions={addable.map((space) => ({
                  id: space.id,
                  label: space.name,
                  icon: libraryIcon(space),
                  onSelect: () =>
                    save(
                      { type: "linkProject", spaceId: space.id, projectId: project.id },
                      "Could not add project to Space",
                    ),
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
        pages={{ checkouts: <Checkouts project={project} />, docs: <ProjectDocs project={project} /> }}
        side={
          <>
            <PanelCard title="Checkouts" jump={{ label: "Checkouts", view: "checkouts" }}>
              {[...Map.groupBy(project.locations, (location) => location.computerId)].map(([computerId, locations]) => {
                const location = locations.find((entry) => entry.git?.kind !== "worktree") ?? locations[0];
                if (!location) return null;
                const computer = world.computers.find((candidate) => candidate.id === computerId);
                if (!computer) return null;
                return (
                  <ResourceRow
                    key={`${location.computerId}:${location.path}`}
                    icon={computerIcon(computer)}
                    label={computer.name}
                    detail={[
                      location.branch,
                      plural(locations.filter((entry) => entry.git?.kind === "worktree").length, "worktree"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    link={linkTo({ kind: "computer", computer })}
                  />
                );
              })}
            </PanelCard>
            <PanelCard title="Spaces">
              <SpaceRows spaces={spaces} world={world} />
            </PanelCard>
            <ProjectDocs project={project} preview />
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
