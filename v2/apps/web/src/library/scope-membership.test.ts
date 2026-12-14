import type { WorldSnapshot } from "@mos/client";
import { createSimulatedClient, freshInstallWorld } from "@mos/client/simulated";
import { ComputerId, ProjectId, SessionId, SpaceId } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { itemInScope } from "./scope-membership";

it("keeps a Space’s saved tabs separate from all sessions in its linked projects", () => {
  const spaceId = SpaceId.parse("spc_release");
  const projectId = ProjectId.parse("prj_matrix");
  const saved = SessionId.parse("ses_saved");
  const other = SessionId.parse("ses_other");
  const world: WorldSnapshot = {
    ...freshInstallWorld,
    spaces: [
      {
        id: spaceId,
        name: "Release day",
        icon: "rocket",
        color: "amber",
        projectIds: [projectId],
        sessionIds: [saved],
        startIn: null,
      },
    ],
  };
  const scope = { kind: "space", spaceId } as const;
  const item = { computerId: ComputerId.parse("cmp_this"), projectId, sessionIds: [other], spaceIds: [] };
  expect(itemInScope(world, scope, item)).toBe(false);
  expect(itemInScope(world, scope, { ...item, sessionIds: [saved] })).toBe(true);
  expect(itemInScope(world, scope, { ...item, spaceIds: [spaceId] })).toBe(true);
  expect(itemInScope(world, { kind: "project", projectId }, item)).toBe(true);

  const otherSpace = SpaceId.parse("spc_planning");
  const client = createSimulatedClient({
    storage: null,
    seed: { ...world, spaces: [...world.spaces, ...world.spaces.map((s) => ({ ...s, id: otherSpace }))] },
  });
  const result = client.dispatch({ type: "unlinkSession", sessionId: saved, spaceId });
  expect(result.ok).toBe(true);
  expect(client.snapshot().spaces.map((s) => [s.id, s.sessionIds, s.projectIds])).toEqual([
    [spaceId, [], [projectId]],
    [otherSpace, [saved], [projectId]],
  ]);
});
