import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Link } from "@tanstack/react-router";
import { Folders, Plus, Trash2 } from "lucide-react";

import { closePlace } from "../keyboard/places";
import { useDispatch, useWorld } from "../world";
import { projectSummary } from "./describe";
import { Directory, useDismissable } from "./directory";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";

export const ProjectsDirectory = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const [lastDeleted, dismiss] = useDismissable(world.lastDeleted);
  const deleted =
    lastDeleted?.kind === "project" ? { index: lastDeleted.index, name: lastDeleted.project.name } : undefined;
  const newProject = (
    <Button variant="primary" size="md" nativeButton={false} render={<Link to="/projects/new" />}>
      <Plus />
      New project
    </Button>
  );
  return (
    <Directory
      title="Projects"
      deleted={deleted}
      onUndo={() => dispatch({ type: "undoDelete" })}
      onDismiss={dismiss}
      create={newProject}
      empty={
        <EmptyState
          icon={<Folders />}
          title="No projects yet"
          body="A project is a folder you work in, on one or more of your computers. Its agents, chats and terminals gather here."
          action={newProject}
        />
      }
      rows={world.projects.map((project) => ({
        key: project.id,
        node: (
          <ListRow
            icon={libraryIcon(project)}
            label={project.name}
            description={projectSummary(world, project)}
            render={<Link to="/projects/$projectId" params={{ projectId: project.id }} />}
            actions={
              <IconButton
                size="sm"
                label={`Delete ${project.name}`}
                icon={<Trash2 />}
                onClick={() => {
                  closePlace(`project:${project.id}`);
                  dispatch({ type: "deleteProject", id: project.id });
                }}
              />
            }
          />
        ),
      }))}
    />
  );
};
