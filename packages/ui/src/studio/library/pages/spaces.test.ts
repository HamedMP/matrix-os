import { expect, test } from "vitest";
import { defaults, fileSession, placeState, tabScope, type SpaceMembership } from "./spaceModel.js";

const first = { id: "one", title: "Existing", tabs: [], projects: [], computerId: "existing" };
const project = { id: "site", title: "Site", tabs: [], projects: ["site"], intakeProjectId: "site" };

test.each(["terminal", "chat"] as const)("first %s on a new computer creates one reusable Space", (kind) => {
  const spaces: SpaceMembership[] = [first];
  const session = { id: "agent-1", kind: "agent" as const, computerId: "new", projectId: "site" };
  expect(fileSession(spaces, session)).toEqual({ kind: "ignore" });
  expect(fileSession(spaces, { ...session, kind })).toEqual({ kind: "create", computerId: "new" });
  expect(fileSession([...spaces, { ...first, id: "two", computerId: "new" }], { ...session, kind: "chat" }))
    .toEqual({ kind: "file", spaceId: "two" });
});

test("a project intake Space follows the project across computers and an explicit choice wins", () => {
  const session = { id: "terminal", kind: "terminal" as const, projectId: "site", computerId: "new" };
  expect(fileSession([first, project], session)).toEqual({ kind: "file", spaceId: "site" });
  expect(fileSession([first, project], { ...session, computerId: "other" })).toEqual({ kind: "file", spaceId: "site" });
  expect(fileSession([first, project], session, "one")).toEqual({ kind: "file", spaceId: "one" });
});

test("unrelated Spaces stay separate", () => {
  expect(fileSession([{ ...first, tabs: ["old-chat"] }], { id: "chat", kind: "chat", computerId: "used" }, undefined, ["used"]))
    .toEqual({ kind: "ignore" });
});

test("quick launches inherit the project computer or Space start location", () => {
  expect(defaults(undefined, { computerId: "release", path: "matrix" })).toEqual({ computerId: "release", path: "matrix" });
  expect(defaults({ ...project, start: { projectId: "site", computerId: "local", path: "/code/site" } }, { computerId: "release" }))
    .toEqual({ computerId: "local", path: "/code/site" });
});

test("global and directory views preserve the place owning the visible tabs", () => {
  const place = { kind: "space" as const, id: "release", label: "Release day" };
  expect(tabScope(place)).toBe("Release day");
  expect(placeState(place, place, "Sessions", true)).toBe("tabs");
  expect(placeState(place, place, "Sessions", false)).toBe("filter");
  expect(placeState(place, place, "Directory")).toBe("tabs");
  expect(placeState(place, place, "Overview")).toBe("on");
  expect(placeState(place, { ...place, id: "other" }, "Sessions", true)).toBe("");
});
