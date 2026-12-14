import type { WorldSnapshot } from "@mos/client";
import { createSimulatedClient, freshInstallWorld } from "@mos/client/simulated";
import { ComputerId, ProjectId, SessionId, SpaceId } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { removalFor } from "./removal";

const here = ComputerId.parse("cmp_this");
const site = ProjectId.parse("prj_site");
const launch = SpaceId.parse("spc_launch");
const fix = SessionId.parse("ses_fix");

const space = {
  id: launch,
  name: "Launch",
  icon: "rocket",
  color: "orange",
  projectIds: [site],
  sessionIds: [fix],
  startIn: null,
} as const satisfies WorldSnapshot["spaces"][number];

const seed: WorldSnapshot = {
  ...freshInstallWorld,
  projects: [
    {
      id: site,
      name: "site",
      icon: "code",
      color: "blue",
      locations: [{ computerId: here, path: "~/site", branch: null }],
    },
  ],
  spaces: [{ ...space, projectIds: [site], sessionIds: [fix] }],
  sessions: [
    {
      id: fix,
      computerId: here,
      projectId: site,
      kind: "agent",
      title: "fix-ci",
      harness: "claude-code",
      accountId: null,
      branch: null,
      status: "working",
      updatedAt: "2026-12-14T10:00:00.000Z",
    },
  ],
};

it("asking to delete names the item and its consequence without changing anything", () => {
  const client = createSimulatedClient({ seed, storage: null });
  const before = client.snapshot();

  expect(removalFor(before, { kind: "space", id: launch })).toEqual({
    target: { kind: "space", id: launch },
    name: "Launch",
    consequence: "Only the Space goes away: its tab stays open and its project is not deleted.",
  });
  expect(removalFor(before, { kind: "project", id: site })?.consequence).toBe(
    "Matrix forgets this project and removes it from 1 Space. Its folders and files stay on your computers. Its session keeps running.",
  );
  expect(client.snapshot()).toBe(before);
});

it("the consequence it names is what deleting actually does", () => {
  const client = createSimulatedClient({ seed, storage: null });
  client.dispatch({ type: "deleteSpace", id: launch });
  expect(client.snapshot().projects.map((project) => project.id)).toEqual([site]);
  expect(client.snapshot().sessions.map((session) => session.id)).toEqual([fix]);

  client.dispatch({ type: "undoDelete" });
  client.dispatch({ type: "deleteProject", id: site });
  expect(client.snapshot().spaces[0]?.projectIds).toEqual([]);
  expect(client.snapshot().sessions.map((session) => session.id)).toEqual([fix]);
});

it("says nothing else changes when the Space is empty, and finds nothing for a missing item", () => {
  const empty: WorldSnapshot = { ...seed, spaces: [{ ...space, projectIds: [], sessionIds: [] }] };
  expect(removalFor(empty, { kind: "space", id: launch })?.consequence).toBe(
    "The Space is empty, so nothing else changes.",
  );
  expect(removalFor(freshInstallWorld, { kind: "project", id: site })).toBeUndefined();
});
