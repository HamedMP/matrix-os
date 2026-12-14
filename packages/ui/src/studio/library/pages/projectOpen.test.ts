import { describe, expect, test } from "vitest";
import { activeMachine, addFolder, destinationPath, identify, openRequest } from "./projectOpen.js";

const local = { id: "local", ready: true };
const remote = { id: "remote", ready: true };
const offline = { id: "offline", ready: false };
const places = [
  { projectId: "matrix", computerId: "remote", path: "~/matrix-os" },
  { projectId: "matrix", computerId: "remote", path: "~/trees/nav", checkoutId: "worktree" },
];

test("the last connected computer survives changes of project and unavailable machines", () => {
  expect(activeMachine([local, remote, offline], ["remote", "local"])).toBe("remote");
  expect(activeMachine([local, remote, offline], ["offline", "local"])).toBe("local");
});

test("one project has independent locations on multiple computers", () => {
  const locations = [{ computerId: "local", path: "~/work/one" }, { computerId: "remote", path: "/work/nav" }];
  expect(addFolder([local, remote], places, " Nav test ", locations)).toEqual({ title: "Nav test", locations });
  expect(identify(places, "remote", "~/trees/nav")).toEqual({ projectId: "matrix", checkoutId: "worktree" });
  expect(identify(places, "local", "~/trees/nav")).toBeUndefined();
  expect(() => addFolder([local, remote], places, "Duplicate", [{ computerId: "remote", path: "~/matrix-os" }])).toThrow("already");
  expect(() => addFolder([local, remote], places, "Invalid", [...locations, locations[0]!])).toThrow("one location");
});

describe("matrix open routing without shell evaluation", () => {
  test("opens the terminal folder and recognizes project and worktree IDs", async () => {
    const read = async (_computer: string, path: string) => ({ kind: "folder" as const, path });
    expect(await openRequest(places, places[0]!, "matrix open .", read))
      .toMatchObject({ kind: "folder", projectId: "matrix" });
    expect(await openRequest(places, places[1]!, "matrix open", read))
      .toMatchObject({ checkoutId: "worktree" });
    expect(destinationPath("~/dev", "../ui")).toBe("~/ui");
  });

  test("the existing file reader decides file, directory and unavailable states", async () => {
    const visited: string[] = [];
    const read = async (_computer: string, path: string) => {
      visited.push(path);
      if (path.endsWith("README.md")) return { kind: "file" as const, path, text: "Docs" };
      if (path.endsWith("missing.md")) return { error: "File unavailable." };
      return { kind: "folder" as const, path };
    };
    expect(await openRequest(places, places[1]!, "matrix open README.md", read)).toMatchObject({ kind: "file", text: "Docs" });
    expect(await openRequest(places, places[1]!, 'matrix open "../New Folder"', read)).toMatchObject({ path: "~/trees/New Folder" });
    expect(await openRequest(places, places[1]!, "matrix open missing.md", read)).toHaveProperty("error");
    expect(await openRequest(places, places[1]!, "matrix open . && echo yes", read)).toHaveProperty("error");
    expect(visited).toHaveLength(3);
  });
});

test("retrying a project on two computers preserves the first opened folder", async () => {
  const { projectIngress } = await import("./projectIngress.js");
  const register = projectIngress();
  const observer = new AbortController().signal;
  const opened: string[] = [];
  const created: string[] = [];
  let secondReady = false;
  const host = {
    computers: [],
    bindingFor(computerId: string) {
      return {
        key: computerId, signal: observer,
        async listFolders() { return { status: "error" as const, code: "unavailable" as const }; },
        createFolderFor(parent: string) {
          return async () => {
            created.push(computerId);
            return { ok: true as const, folder: parent + "/site" };
          };
        },
        async openProject() {
          if (computerId === remote.id && !secondReady) return { status: "error" as const, code: "offline" as const };
          opened.push(computerId);
          return { status: "opened" as const };
        },
      };
    },
  };
  const options = {
    title: "site", registerExisting: false, host, observer,
    folderRequestId: () => "req_folder_test",
    locations: [
      { computerId: local.id, path: "~/projects/site", parent: "~/projects" },
      { computerId: remote.id, path: "~/projects/site", parent: "~/projects" },
    ],
  };
  expect(await register(options)).toHaveProperty("error");
  expect(opened).toEqual([local.id]);
  secondReady = true;
  expect(await register(options)).toEqual({ first: { computerId: local.id, path: "projects/site" } });
  expect(created).toEqual([local.id, remote.id]);
  expect(opened).toEqual([local.id, remote.id]);
});
