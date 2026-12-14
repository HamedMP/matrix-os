import { isLiveSpaceId } from "@mos/client";
import { projectsIn } from "@mos/client";
import type { Space } from "@mos/contracts";
import { ActionMenu } from "@mos/ui/components/action-menu";
import { Button } from "@mos/ui/components/button";
import { Card } from "@mos/ui/components/card";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Link, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { FolderPlus, MessageSquare, SquareTerminal, Trash2, X } from "lucide-react";

import { openNewChat } from "../chat/open";
import { runNewTerminal } from "../terminal/keys";

import { useWorld } from "../world";
import { projectSummary, spaceSummary } from "./describe";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";
import { PlaceOverview } from "./place-overview";
import { PlaceName } from "./place-rename";
import { Gone } from "./gone";

import { useSavePlace } from "./save-place";
import { SpaceStartFields } from "./space-start";

const SpacePage = ({ space }: { readonly space: Space }) => {
  const world = useWorld();
  const router = useRouter();
  const save = useSavePlace();
  const actions = useLibraryActions();
  const { view } = useSearch({ from: "/spaces/$spaceId" });
  const navigate = useNavigate({ from: "/spaces/$spaceId" });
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
          onSelect: () =>
            save({ type: "linkProject", spaceId: space.id, projectId: project.id }, "Could not add project"),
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
          title: isLiveSpaceId(space.id) ? (
            <h1 className="truncate text-title">{space.name}</h1>
          ) : (
            <PlaceName key={space.id} target={{ kind: "space", item: space }} />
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
        lead={
          <SpaceStartFields
            world={world}
            space={space}
            start={space.startIn}
            onChange={(startIn) =>
              save({ type: "updateSpace", id: space.id, startIn }, "Could not save starting folder")
            }
          />
        }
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
                        onClick={() =>
                          save(
                            { type: "unlinkProject", spaceId: space.id, projectId: project.id },
                            "Could not remove project from Space",
                          )
                        }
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
