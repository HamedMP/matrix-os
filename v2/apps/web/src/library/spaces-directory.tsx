import { Button } from "@mos/ui/components/button";
import { Link } from "@tanstack/react-router";
import { LayoutGrid, Plus } from "lucide-react";

import { useDispatch, useWorld } from "../world";
import { sessionCounts, spaceProjects } from "./describe";
import { Directory, Entry, useDismissable } from "./directory";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";
import { useLibraryActions } from "./library-actions";

export const SpacesDirectory = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const actions = useLibraryActions();
  const [lastDeleted, dismiss] = useDismissable(world.lastDeleted);
  const deleted =
    lastDeleted?.kind === "space" ? { index: lastDeleted.index, name: lastDeleted.space.name } : undefined;
  const newSpace = (align: "center" | "end") => (
    <Button
      variant="primary"
      size="md"
      onClick={(event) => actions.edit({ kind: "new-space" }, event.currentTarget, { align })}
    >
      <Plus />
      New Space
    </Button>
  );
  return (
    <Directory
      title="Spaces"
      columns={["Name", "Projects", "Tabs", "Working", "Needs you"]}
      deleted={deleted}
      onUndo={() => dispatch({ type: "undoDelete" })}
      onDismiss={dismiss}
      create={newSpace("end")}
      empty={
        <EmptyState
          icon={<LayoutGrid />}
          title="No Spaces yet"
          body="A Space keeps the projects and sessions for one piece of work together, across all your computers."
          action={newSpace("center")}
        />
      }
      rows={world.spaces.map((space) => ({
        key: space.id,
        node: (
          <Entry
            onEdit={(anchor) => actions.edit({ kind: "space", id: space.id }, anchor)}
            onDelete={() => actions.remove({ kind: "space", id: space.id })}
            row={{
              icon: libraryIcon(space),
              label: space.name,
              detail: spaceProjects(world, space),
              counts: sessionCounts(
                world.sessions.filter((session) => space.sessionIds.includes(session.id)),
                "tab",
              ),
              render: <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} />,
            }}
          />
        ),
      }))}
    >
      {actions.ui}
    </Directory>
  );
};
