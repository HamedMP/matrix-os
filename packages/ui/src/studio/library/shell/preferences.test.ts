import { expect, test } from "vitest";
import { readLibraryLayout, writeLibraryLayout } from "./preferences";

test("restores pinned place and session order without persisting an open preview", () => {
  const serialized = writeLibraryLayout({
    placesVisible: true,
    places: { active: "project", tabs: [
      { id: "main", preview: false, pinned: true, location: { kind: "overview", place: "main" } },
      { id: "project", preview: true, location: { kind: "overview", place: "project" } },
    ] },
    sessions: { main: { order: ["terminal-2", "terminal-1"], pins: ["terminal-2"] } },
  });
  const hydrated = readLibraryLayout(serialized);
  expect(hydrated?.places.tabs.map(tab => tab.id)).toEqual(["main"]);
  expect(hydrated?.places.active).toBe("main");
  expect(hydrated?.sessions.main?.pins).toEqual(["terminal-2"]);
  expect(readLibraryLayout('{"version":0}')).toBeUndefined();
});
