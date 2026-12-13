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
