import { afterEach, describe, expect, it } from "vitest";
import { createActions, railItems, sidebarPanes, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerRabbitsStudio } from "../../../packages/ui/src/rabbits/studio-registration.js";

afterEach(() => { railItems.clear(); sidebarPanes.clear(); studioCommands.clear(); tabSurfaces.clear(); createActions.clear(); });

describe("Rabbits in the Studio registries", () => {
  it("registers the rail item, pane and command behind studio_v2_rabbits and unregisters them", () => {
    const opened: unknown[] = [];
    const off = registerRabbitsStudio({ openTab: (ref) => opened.push(ref), openSettings: () => undefined }, { pane: () => null, gallery: () => null });
    expect(railItems.get("rabbits")).toMatchObject({ label: "Rabbits", flag: "studio_v2_rabbits" });
    expect(sidebarPanes.get("rabbits")).toMatchObject({ railId: "rabbits", flag: "studio_v2_rabbits" });
    studioCommands.get("rabbits.open")!.run();
    expect(opened[0]).toEqual({ kind: "builtin", computerId: "local", path: "__rabbits__" });
    expect(tabSurfaces.get("builtin:__rabbits__")).toMatchObject({ kind: "builtin", path: "__rabbits__", flag: "studio_v2_rabbits" });
    studioCommands.get("rabbits.new")!.run();
    createActions.get("rabbits.new")!.run();
    expect(opened.slice(1)).toEqual([
      { kind: "builtin", computerId: "local", path: "__rabbits__", instance: "hatch", params: { view: "hatch" } },
      { kind: "builtin", computerId: "local", path: "__rabbits__", instance: "hatch", params: { view: "hatch" } },
    ]);
    expect(visibleEntries(railItems.list(), () => false)).toEqual([]);
    expect(visibleEntries(railItems.list(), (flag) => flag === "studio_v2_rabbits").map((item) => item.id)).toEqual(["rabbits"]);
    off();
    expect([railItems.list(), sidebarPanes.list(), studioCommands.list(), tabSurfaces.list(), createActions.list()].map((list) => list.length)).toEqual([0, 0, 0, 0, 0]);
  });
});
