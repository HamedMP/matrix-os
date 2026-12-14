import type { WorldSnapshot } from "@mos/client";

import type { LiveItem } from "./live";
import type { Scope } from "./scope";

/** Whether an item belongs to the place the sidebar is scoped to. */
export const itemInScope = (
  world: WorldSnapshot,
  scope: Scope,
  item: Pick<LiveItem, "computerId" | "projectId" | "spaceIds" | "sessionIds">,
) => {
  switch (scope.kind) {
    case "all":
      return true;
    case "computer":
      return item.computerId === scope.computerId;
    case "project":
      return item.projectId === scope.projectId;
    case "space": {
      const space = world.spaces.find((candidate) => candidate.id === scope.spaceId);
      return (
        item.spaceIds.includes(scope.spaceId) || Boolean(space?.sessionIds.some((id) => item.sessionIds.includes(id)))
      );
    }
  }
};
