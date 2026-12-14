import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { ListRow } from "@mos/ui/components/list-row";
import { Link } from "@tanstack/react-router";
import { LayoutGrid, Plus, Trash2 } from "lucide-react";

import { closePlace } from "../keyboard/places";
import { useDispatch, useWorld } from "../world";
import { spaceSummary } from "./describe";
import { Directory, useDismissable } from "./directory";
import { EmptyState } from "./empty-state";
import { libraryIcon } from "./icons";

export const SpacesDirectory = () => {
  const world = useWorld();
  const dispatch = useDispatch();
  const [lastDeleted, dismiss] = useDismissable(world.lastDeleted);
  const deleted =
    lastDeleted?.kind === "space" ? { index: lastDeleted.index, name: lastDeleted.space.name } : undefined;
  const newSpace = (
    <Button variant="primary" size="md" nativeButton={false} render={<Link to="/spaces/new" />}>
      <Plus />
      New Space
    </Button>
  );
  return (
    <Directory
      title="Spaces"
      deleted={deleted}
      onUndo={() => dispatch({ type: "undoDelete" })}
      onDismiss={dismiss}
      create={newSpace}
      empty={
        <EmptyState
          icon={<LayoutGrid />}
          title="No Spaces yet"
          body="A Space keeps the projects and sessions for one piece of work together, across all your computers."
          action={newSpace}
        />
      }
      rows={world.spaces.map((space) => ({
        key: space.id,
        node: (
          <ListRow
            icon={libraryIcon(space)}
            label={space.name}
            description={spaceSummary(world, space)}
            render={<Link to="/spaces/$spaceId" params={{ spaceId: space.id }} />}
            actions={
              <IconButton
                size="sm"
                label={`Delete ${space.name}`}
                icon={<Trash2 />}
                onClick={() => {
                  closePlace(`space:${space.id}`);
                  dispatch({ type: "deleteSpace", id: space.id });
                }}
              />
            }
          />
        ),
      }))}
    />
  );
};
