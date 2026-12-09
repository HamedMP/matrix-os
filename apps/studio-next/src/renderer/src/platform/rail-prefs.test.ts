import { beforeEach, describe, expect, it } from "vitest";
import type { RailItem } from "./build-registry";
import { restoreRailPrefs, useRailPrefs, visibleRail } from "./rail-prefs";

const Icon = () => null;
const item = (featureId: string, order: number, extra: Partial<RailItem> = {}): RailItem => ({ featureId, label: featureId, icon: Icon, order, position: "top", ...extra });
const RAIL: RailItem[] = [
  item("studio", 10), item("agents", 20), item("team", 30), item("schedules", 60), item("more", 80),
  item("tasks", 65, { pinnedByDefault: false }), item("settings", 0, { position: "bottom" }),
];
const ids = (items: readonly RailItem[]) => items.map((entry) => entry.featureId);

describe("Customize the rail (91.1-91.3)", () => {
  beforeEach(() => useRailPrefs.getState().reset());

  it("shows pinned destinations, then More, with Tasks waiting under Not pinned", () => {
    const view = visibleRail(RAIL, useRailPrefs.getState());
    expect(ids(view.top)).toEqual(["studio", "agents", "team", "schedules"]);
    expect(view.more?.featureId).toBe("more");
    expect(ids(view.bottom)).toEqual(["settings"]);
  });

  it("pins Tasks and unpins Schedules (91.2 / 91.3); Studio and Settings stay locked", () => {
    const prefs = useRailPrefs.getState();
    prefs.setPinned("tasks", true);
    prefs.setPinned("schedules", false);
    prefs.setPinned("studio", false);
    expect(ids(visibleRail(RAIL, useRailPrefs.getState()).top)).toEqual(["studio", "agents", "team", "tasks"]);
  });

  it("reorders by drag but never moves Studio from the top", () => {
    useRailPrefs.getState().move("team", "agents", RAIL);
    expect(ids(visibleRail(RAIL, useRailPrefs.getState()).top)).toEqual(["studio", "team", "agents", "schedules"]);
    useRailPrefs.getState().move("schedules", "studio", RAIL);
    expect(ids(visibleRail(RAIL, useRailPrefs.getState()).top)[0]).toBe("studio");
    useRailPrefs.getState().reset();
    expect(ids(visibleRail(RAIL, useRailPrefs.getState()).top)).toEqual(["studio", "agents", "team", "schedules"]);
  });

  it("drops saved values it does not recognise", () => {
    expect(restoreRailPrefs({ order: ["agents", "../x", 3, "agents"], pinned: { tasks: true, bad: "yes", "": true } })).toEqual({ order: ["agents"], pinned: { tasks: true } });
    expect(restoreRailPrefs("nope")).toEqual({ order: [], pinned: {} });
  });
});
