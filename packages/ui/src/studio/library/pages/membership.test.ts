import { expect, test } from "vitest";
import { projectMeta, repoName, updateProject } from "./projectMeta.js";
import { defaults, linkProject, linked, linkTab, scopeText } from "./spaceModel.js";

const website = { computerId: "team", path: "projects/website" };
const home = { computerId: "local" };

test("a blank Space starts in Home even after attaching a tab", () => {
  const space = linkTab({ tabs: [], projects: [], computerId: undefined }, "terminal-1", true);
  expect(defaults(space, home)).toEqual(home);
});

test("sharing a project does not copy sessions or change the start folder", () => {
  const initial = { tabs: [], projects: [], computerId: undefined };
  const shared = linkProject(linkProject(initial, "website", true), "website", true);
  const other = linkProject(initial, "website", true);
  expect(linked(shared)).toEqual(["website"]);
  expect(linked(other)).toEqual(["website"]);
  expect(shared.tabs).toEqual([]);
  expect(defaults(shared, home)).toEqual(home);
  const started = linkTab({ ...shared, start: { projectId: "website", ...website } }, "terminal-1", true);
  expect(defaults(started, home)).toEqual(website);
  const removed = linkProject(started, "website", false);
  expect(defaults(removed, home)).toEqual(home);
  expect(removed.tabs).toEqual(["terminal-1"]);
  expect(linked(other)).toEqual(["website"]);
});

test("one terminal belongs to two Spaces and can be removed independently", () => {
  const first = linkTab({ tabs: [], projects: [] }, "terminal-1", true);
  const second = linkTab(linkTab({ tabs: [], projects: [] }, "terminal-1", true), "terminal-1", true);
  expect(second.tabs).toEqual(["terminal-1"]);
  expect(linkTab(second, "terminal-1", false).tabs).toEqual([]);
  expect(first.tabs).toEqual(["terminal-1"]);
});

test("scope names expose what is included", () => {
  expect(scopeText("computer", "This computer")).toBe("On This computer");
  expect(scopeText("project", "matrix-os")).toBe("In matrix-os");
  expect(scopeText("space", "Release day")).toBe("In Release day");
});

test("project appearance can change without altering repository identity", () => {
  const initial = projectMeta("finna", "/projects/finna");
  const renamed = updateProject(initial, { title: "Website", icon: "Leaf", color: "mint" });
  expect(renamed).toMatchObject({ title: "Website", icon: "Leaf" });
  expect(repoName(updateProject(renamed, { title: "Site" }))).toBe("finna");
  expect(renamed.path).toBe(initial.path);
});
