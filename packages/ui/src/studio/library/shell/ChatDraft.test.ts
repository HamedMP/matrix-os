import { describe, expect, it } from "vitest";
import { draftPlaces } from "./ChatDraft";
import type { PlaceRow } from "./Places";

const project = (id: string, label: string, computerId: string): PlaceRow => ({
  key: id + computerId,
  label,
  scope: { kind: "project", id, computerId },
});

describe("Library chat placements", () => {
  it("lists each project once with its distinct computers in sidebar order", () => {
    expect(draftPlaces({
      Computers: [],
      Spaces: [],
      Projects: [project("app", "App", "one"), project("tool", "Tool", "two"),
        project("app", "Renamed", "one"), project("app", "App", "three")],
    }).projects).toEqual([
      { id: "app", label: "App", computerIds: ["one", "three"] },
      { id: "tool", label: "Tool", computerIds: ["two"] },
    ]);
  });
});
