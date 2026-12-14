import { expect, test } from "vitest";
import { initialNavigation, stepHistory, visit } from "./nav";
import { closePlace, keepPlace, openPlace, previewPlace, type PlaceState } from "./placeTabs";
import { closeSession, openFocus, setWindowTabs, visibleSessions } from "./windowModel";

function initialPlaces(): PlaceState {
  return { tabs: [{ id: "main", preview: false, location: { kind: "overview", place: "main" } }], active: "main" };
}

test("one preview is reused across computers, projects, and Spaces until engaged", () => {
  let state = previewPlace(initialPlaces(), "local");
  state = previewPlace(state, "project");
  state = previewPlace(state, "space");
  expect(state.tabs.map(tab => [tab.id, tab.preview])).toEqual([["main", false], ["space", true]]);
  state = keepPlace(state);
  state = previewPlace(state, "project");
  expect(state.tabs.map(tab => [tab.id, tab.preview])).toEqual([["main", false], ["space", false], ["project", true]]);
  state = openPlace(state, "project").state;
  expect(state.tabs.at(-1)?.preview).toBe(false);
  expect(previewPlace(state, "remote").tabs).toHaveLength(4);
});

test("returning to a place restores its working tab and closing a place leaves session state intact", () => {
  let state = previewPlace(initialPlaces(), "space");
  state = keepPlace(state, { kind: "session", place: "space", tab: "session-8" });
  state = openPlace(state, "main").state;
  const opened = openPlace(state, "space");
  expect(opened.location).toEqual({ kind: "session", place: "space", tab: "session-8" });
  expect(opened.state.tabs).toHaveLength(2);
  expect(closePlace(opened.state, "space").location).toEqual({ kind: "overview", place: "main" });
  expect(state.tabs[1].location).toEqual(opened.location);
});

test("back and forward preserve the session and a new visit discards the forward path", () => {
  const overview = { kind: "overview", place: "main" } as const;
  const work = { kind: "session", place: "main", tab: "t1" } as const;
  const sessions = { kind: "sessions" } as const;
  const trail = visit(visit(initialNavigation(overview), work), sessions);
  const back = stepHistory(trail, -1);
  expect(back.entries[back.at]).toEqual(work);
  expect(stepHistory(back, 1)).toEqual(trail);
  const next = visit(back, { kind: "directory", directory: "Spaces" });
  expect(next.entries).toEqual([overview, work, { kind: "directory", directory: "Spaces" }]);
});

test("a focused Space closes its own tab and moves the strip without changing the owner session inventory", () => {
  const sessions = ["a", "b", "c"];
  const focus = openFocus("space");
  const closed = closeSession(focus, "b");
  expect(visibleSessions(sessions, closed)).toEqual(["a", "c"]);
  expect(visibleSessions(sessions, focus)).toEqual(sessions);
  const moved = setWindowTabs(closed, "left");
  expect(moved.edge).toBe("left");
  expect(visibleSessions(sessions, moved)).toEqual(["a", "c"]);
});
