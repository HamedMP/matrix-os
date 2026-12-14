import { sessionsIn } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { Link } from "@tanstack/react-router";
import { Folders, Plus } from "lucide-react";

import { useDispatch, useWorld } from "../world";
import { projectCheckouts, sessionCounts } from "./describe";
import { Directory, Entry, useDismissable } from "./directory";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";

export const ProjectsDirectory = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const actions = useLibraryActions();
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
      columns={["Name", "Checked out on", "Sessions", "Working", "Needs you"]}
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
          <Entry
            onEdit={(anchor) => actions.edit({ kind: "project", id: project.id }, anchor)}
            onDelete={() => actions.remove({ kind: "project", id: project.id })}
            row={{
              icon: libraryIcon(project),
              label: project.name,
              detail: projectCheckouts(world, project),
              counts: sessionCounts(sessionsIn(world, project), "session"),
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
