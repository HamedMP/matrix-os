import { expect, it } from "vitest";
import { libraryLaunch } from "../../packages/ui/src/studio/model/library-launch";
import { StudioSpaceSchema } from "@matrix-os/contracts/studio";

const local = { kind: "native", deviceId: "f9127e66-72e3-40d0-9ee1-62498e782ed6", sshHost: null } as const;
const ssh = { ...local, sshHost: "ci" };
const runtime = { kind: "runtime", runtimeSlot: "primary" } as const;
const computers = { local, "ssh:ci": ssh, main: runtime };
const space = StudioSpaceSchema.parse({
  id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a",
  revision: 1,
  name: "new",
  placement: { kind: "computer", computer: local },
  linkedProject: null,
  color: null,
  pinned: false,
  source: { kind: "created" },
  updatedAt: "2026-12-11T12:00:00Z",
});
const scope = { kind: "space", id: "user:" + space.id } as const;
it("uses a new Space's home without inheriting the previous project", () => {
  expect(libraryLaunch(scope, { spaces: [space], computers }, "ssh:ci")).toEqual({ computerId: "local" });
});
it("keeps the last active computer for an unbound Space and the selected machine for an imported one", () => {
  expect(libraryLaunch(scope, { spaces: [{ ...space, placement: { kind: "all" } }], computers }, "ssh:ci")).toEqual({
    computerId: "ssh:ci",
  });
  expect(libraryLaunch({ kind: "space", id: "build", computerId: "ssh:ci" }, { spaces: [], computers }, "main")).toEqual({
    computerId: "ssh:ci",
  });
});
it("uses the linked checkout even when another computer was last focused", () => {
  const linked = { ...space, linkedProject: { folder: { computer: runtime, path: "work/site" } } };
  expect(libraryLaunch(scope, { spaces: [linked], computers }, "local")).toEqual({ computerId: "main", folder: "work/site" });
});
it("does not redirect a stale Space or same-named host from a different device to the current runtime", () => {
  expect(libraryLaunch(scope, { spaces: [], computers }, "main")).toBeNull();
  expect(
    libraryLaunch(scope, { spaces: [space], computers: { main: runtime, local: { ...local, deviceId: "other" } } }, "main"),
  ).toBeNull();
});
