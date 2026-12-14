import { ComputerId, ProjectId, SpaceId, RemoteComputer } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { webComputers, withComputers } from "../computers/index.ts";
import { createSimulatedClient, freshInstallWorld, type WorldStorage } from "./index.ts";

const here = ComputerId.parse("cmp_this");
const site = ProjectId.parse("prj_site");
const app = ProjectId.parse("prj_app");
const launch = SpaceId.parse("spc_launch");

function memory(initial: string | null = null): WorldStorage & { contents: () => string | null } {
  let contents = initial;
  return {
    read: () => contents,
    write: (value) => {
      contents = value;
    },
    contents: () => contents,
  };
}

const createProject = (id: ProjectId, name: string) => ({
  type: "createProject" as const,
  id,
  name,
  locations: [{ computerId: here, path: `~/${name}` }],
});

it("creates, renames and recolours a project, and tells subscribers once per change", () => {
  const client = createSimulatedClient({ storage: null });
  let changes = 0;
  client.subscribe(() => changes++);

  expect(client.dispatch(createProject(site, "site"))).toEqual({ ok: true });
  expect(client.snapshot().projects).toEqual([
    {
      id: site,
      name: "site",
      icon: "letter",
      color: "gray",
      locations: [{ computerId: here, path: "~/site", branch: null }],
    },
  ]);
  const before = client.snapshot();
  expect(client.dispatch({ type: "updateProject", id: site, name: "  Site  ", color: "blue" })).toEqual({ ok: true });
  expect(client.snapshot().projects[0]).toMatchObject({ name: "Site", color: "blue", icon: "letter" });
  expect(before.projects[0]?.name).toBe("site");
  expect(changes).toBe(2);
});

it("rejects invalid, duplicate and unknown references without changing the world", () => {
  const client = createSimulatedClient({ storage: null });
  client.dispatch(createProject(site, "site"));
  const world = client.snapshot();

  expect(client.dispatch(createProject(site, "again"))).toEqual({ ok: false, error: "exists" });
  expect(client.dispatch({ ...createProject(app, "app"), name: "   " })).toEqual({ ok: false, error: "invalid" });
  expect(
    client.dispatch({
      type: "createProject",
      id: app,
      name: "app",
      locations: [{ computerId: ComputerId.parse("cmp_gone"), path: "~/app" }],
    }),
  ).toEqual({ ok: false, error: "unknown-computer" });
  expect(client.dispatch({ type: "createProject", id: app, name: "app", locations: [] })).toEqual({
    ok: false,
    error: "invalid",
  });
  expect(client.dispatch({ type: "deleteSpace", id: launch })).toEqual({ ok: false, error: "not-found" });
  expect(client.dispatch({ type: "linkProject", spaceId: launch, projectId: site })).toEqual({
    ok: false,
    error: "not-found",
  });
  expect(client.snapshot()).toBe(world);
});

it("keeps project names unique, ignoring case and spaces, on create, rename and undo", () => {
  const client = createSimulatedClient({ storage: null });
  client.dispatch(createProject(site, "site"));
  client.dispatch(createProject(app, "app"));

  expect(client.dispatch({ ...createProject(ProjectId.parse("prj_copy"), "x"), name: " SITE " })).toEqual({
    ok: false,
    error: "exists",
  });
  expect(client.dispatch({ type: "updateProject", id: app, name: "Site" })).toEqual({ ok: false, error: "exists" });
  expect(client.dispatch({ type: "updateProject", id: site, name: "SITE", icon: "leaf" })).toEqual({ ok: true });

  client.dispatch({ type: "deleteProject", id: app });
  client.dispatch({ type: "updateProject", id: site, name: "App" });
  expect(client.dispatch({ type: "undoDelete" })).toEqual({ ok: false, error: "exists" });
  expect(client.snapshot().projects.map((project) => project.name)).toEqual(["App"]);
});

it("links and unlinks projects in a Space idempotently", () => {
  const client = createSimulatedClient({ storage: null });
  client.dispatch(createProject(site, "site"));
  client.dispatch(createProject(app, "app"));
  client.dispatch({ type: "createSpace", id: launch, name: "Launch", projectIds: [site] });

  expect(client.dispatch({ type: "linkProject", spaceId: launch, projectId: app })).toEqual({ ok: true });
  const linked = client.snapshot();
  expect(client.dispatch({ type: "linkProject", spaceId: launch, projectId: app })).toEqual({ ok: true });
  expect(client.snapshot()).toBe(linked);
  expect(linked.spaces[0]?.projectIds).toEqual([site, app]);

  client.dispatch({ type: "unlinkProject", spaceId: launch, projectId: site });
  expect(client.snapshot().spaces[0]?.projectIds).toEqual([app]);
  expect(
    client.dispatch({
      type: "createSpace",
      id: SpaceId.parse("spc_x"),
      name: "X",
      projectIds: [ProjectId.parse("prj_gone")],
    }),
  ).toEqual({
    ok: false,
    error: "unknown-project",
  });
});

it("undoes the last project delete, restoring its position and its Space links", () => {
  const client = createSimulatedClient({ storage: null });
  client.dispatch(createProject(site, "site"));
  client.dispatch(createProject(app, "app"));
  client.dispatch({ type: "createSpace", id: launch, name: "Launch", projectIds: [site, app] });

  client.dispatch({ type: "deleteProject", id: site });
  expect(client.snapshot().projects.map((project) => project.id)).toEqual([app]);
  expect(client.snapshot().spaces[0]?.projectIds).toEqual([app]);
  expect(client.snapshot().lastDeleted).toMatchObject({ kind: "project", index: 0 });

  expect(client.dispatch({ type: "undoDelete" })).toEqual({ ok: true });
  expect(client.snapshot().projects.map((project) => project.id)).toEqual([site, app]);
  expect(client.snapshot().spaces[0]?.projectIds).toEqual([app, site]);
  expect(client.snapshot().lastDeleted).toBeNull();
  expect(client.dispatch({ type: "undoDelete" })).toEqual({ ok: false, error: "nothing-to-undo" });
});

it("undoes a Space delete without bringing back projects deleted since", () => {
  const client = createSimulatedClient({ storage: null });
  client.dispatch(createProject(site, "site"));
  client.dispatch({ type: "createSpace", id: launch, name: "Launch", projectIds: [site] });
  client.dispatch({ type: "deleteSpace", id: launch });
  expect(client.snapshot().spaces).toEqual([]);
  expect(client.dispatch({ type: "undoDelete" })).toEqual({ ok: true });
  expect(client.snapshot().spaces.map((space) => space.name)).toEqual(["Launch"]);
});

it("persists the world and restores it in a new client", () => {
  const storage = memory();
  const first = createSimulatedClient({ storage });
  first.dispatch(createProject(site, "site"));
  first.dispatch({
    type: "createSpace",
    id: launch,
    name: "Launch",
    projectIds: [site],
    startIn: { computerId: here, path: "~/site" },
  });

  const reopened = createSimulatedClient({ storage });
  expect(reopened.snapshot().projects).toEqual(first.snapshot().projects);
  expect(reopened.snapshot().spaces).toEqual(first.snapshot().spaces);
  expect(reopened.snapshot().lastDeleted).toBeNull();
});

it.each([
  ["not JSON", "{oops"],
  ["the wrong version", JSON.stringify({ ...freshInstallWorld, version: 2 })],
  ["a malformed project", JSON.stringify({ ...freshInstallWorld, version: 1, projects: [{ id: "nope" }] })],
  ["a non-object", "42"],
  ["too much data", "x".repeat(2_000_001)],
])("starts from a fresh world when storage holds %s", (_label, raw) => {
  const client = createSimulatedClient({ storage: memory(raw) });
  expect(client.snapshot()).toBe(freshInstallWorld);
});

it("drops dangling links when storage was edited by hand", () => {
  const raw = JSON.stringify({
    ...freshInstallWorld,
    version: 1,
    spaces: [
      {
        id: launch,
        name: "Launch",
        icon: "rocket",
        color: "orange",
        projectIds: [site],
        sessionIds: [],
        startIn: { computerId: "cmp_gone", path: "~" },
      },
    ],
  });
  const client = createSimulatedClient({ storage: memory(raw) });
  expect(client.snapshot().spaces[0]).toMatchObject({ projectIds: [], startIn: null });
});

it("keeps working when the browser refuses to save", () => {
  const client = createSimulatedClient({
    storage: {
      read: () => null,
      write: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    },
  });
  expect(client.dispatch(createProject(site, "site"))).toEqual({ ok: true });
  expect(client.snapshot().projects).toHaveLength(1);
});

it("renames, re-icons and recolours a computer, and keeps it after a reload", () => {
  const storage = memory();
  const client = createSimulatedClient({ storage });
  expect(client.dispatch({ type: "updateComputer", id: here, name: "Studio Mac", icon: "desktop" })).toEqual({
    ok: true,
  });
  expect(client.dispatch({ type: "updateComputer", id: here, color: "green" })).toEqual({ ok: true });
  expect(createSimulatedClient({ storage }).snapshot().computers[0]).toMatchObject({
    id: here,
    name: "Studio Mac",
    icon: "desktop",
    color: "green",
  });
  expect(client.dispatch({ type: "updateComputer", id: ComputerId.parse("cmp_gone"), name: "x" })).toEqual({
    ok: false,
    error: "not-found",
  });
  expect(client.dispatch({ type: "updateComputer", id: here, name: "  " })).toEqual({ ok: false, error: "invalid" });
});

it("keeps discovered locations through cold reload without persisting live computers or accepting stale IDs", () => {
  const storage = memory();
  const computerId = ComputerId.parse("cmp_build");
  const remote = RemoteComputer.parse({
    id: computerId,
    name: "Build",
    host: "build",
    os: "linux",
    arch: "x64",
    addedAt: new Date().toISOString(),
  });
  const connected = { ...webComputers, snapshot: () => ({ ...webComputers.snapshot(), computers: [remote] }) };
  const client = withComputers(createSimulatedClient({ storage }), connected);
  const startIn = { computerId, path: "~/work" };
  expect(client.dispatch({ ...createProject(site, "work"), locations: [startIn] })).toEqual({ ok: true });
  expect(client.dispatch({ type: "createSpace", id: launch, name: "Work", startIn, projectIds: [site] })).toEqual({
    ok: true,
  });
  const cold = createSimulatedClient({ storage });
  expect(cold.snapshot().computers).toEqual(freshInstallWorld.computers);
  expect(cold.snapshot().projects).toEqual(client.snapshot().projects);
  expect(cold.snapshot().spaces).toEqual(client.snapshot().spaces);
  expect(cold.dispatch({ type: "updateSpace", id: launch, startIn })).toEqual({ ok: false, error: "unknown-computer" });
  const reopened = withComputers(cold, connected);
  expect(reopened.snapshot().computers).toHaveLength(2);
  expect(reopened.dispatch({ type: "updateSpace", id: launch, startIn })).toEqual({ ok: true });
});
