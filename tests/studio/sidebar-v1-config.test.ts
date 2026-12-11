import { expect, it } from "vitest";
import { SidebarUiConfigV2Schema, defaultSidebarUiConfigV2, type SidebarCustomSectionFilter } from "@matrix-os/contracts/studio";
import { matchesSidebarV1CustomFilter, projectSidebarV1Config } from "../../packages/ui/src/studio/model/sidebar-v1-config";

const main = "computer:main";
const build = "computer:build";
const space = "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a";
const filter: SidebarCustomSectionFilter = { computerIds: [build], itemKinds: ["terminal"], statuses: ["working", "needs-you"], spaceIds: [space], titleContains: "deploy" };

it("keeps the approved upper section order, preserves lower aliases, and reads owner style and split", () => {
  const config = SidebarUiConfigV2Schema.parse({
    ...defaultSidebarUiConfigV2(), revision: 14, density: "compact", style: { spaceMark: "star" }, layout: { split: 60 },
    sections: [
      { kind: "pinned", hidden: true },
      { kind: "custom", id: "deploys", title: "Deploys", filter },
      { kind: "projects" },
      { kind: "computers", collapsed: true },
      { kind: "live", collapsed: true },
    ],
  });
  const result = projectSidebarV1Config(config);
  expect(result.upper.map(({ kind }) => kind)).toEqual(["custom", "projects", "computers"]);
  expect(result.upper[0]).toMatchObject({ kind: "custom", id: "deploys", filter });
  expect(result.upper[2]).toMatchObject({ collapsed: true });
  expect(result.lower).toEqual({ kind: "scoped-list", collapsed: true });
  expect(result).toMatchObject({ density: "compact", spaceMark: "star", split: 0.6 });
  expect(config.sections[4]?.kind).toBe("live");
});

it("uses the typed defaults and lets an explicit lower slot take priority over a historical alias", () => {
  const config = defaultSidebarUiConfigV2();
  expect(projectSidebarV1Config(config)).toMatchObject({
    upper: [{ kind: "pinned" }, { kind: "computers" }, { kind: "projects" }],
    lower: { kind: "scoped-list" }, density: "comfortable", spaceMark: "color", split: 0.5,
  });
  expect(projectSidebarV1Config({ ...config, sections: [{ kind: "live" }, { kind: "scoped-list", hidden: true }] }).lower).toBeNull();
});

it("matches only authorized exact identities and literal case-insensitive title text", () => {
  const item = { computerId: build, spaceIds: [space], kind: "terminal", status: "needs-you", title: "DEPLOY [test]" } as const;
  expect(matchesSidebarV1CustomFilter(filter, item)).toBe(true);
  expect(matchesSidebarV1CustomFilter(filter, { ...item, computerId: main })).toBe(false);
  expect(matchesSidebarV1CustomFilter(filter, { ...item, spaceIds: [] })).toBe(false);
  expect(matchesSidebarV1CustomFilter(filter, { ...item, status: "idle" })).toBe(false);
  expect(matchesSidebarV1CustomFilter(filter, { ...item, kind: "agent" })).toBe(false);
  expect(matchesSidebarV1CustomFilter({ titleContains: "[test]" }, item)).toBe(true);
  expect(matchesSidebarV1CustomFilter({ titleContains: ".*" }, item)).toBe(false);
});
