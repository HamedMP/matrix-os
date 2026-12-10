import { afterEach, describe, expect, it, vi } from "vitest";
import { createActions, railItems, sidebarPanes, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { rabbitsInitialView, registerRabbitsStudio, type RabbitsStudioHost } from "../../../packages/ui/src/rabbits/studio-registration.js";

afterEach(() => { railItems.clear(); sidebarPanes.clear(); studioCommands.clear(); tabSurfaces.clear(); createActions.clear(); });

describe("Rabbits in the Studio registries", () => {
  it("gives path-keyed Web windows a separate, restorable Hatch surface and a new launch key", () => {
    const gallery = () => null;
    const hatch = () => null;
    const openTab = vi.fn<RabbitsStudioHost["openTab"]>();
    registerRabbitsStudio({ openTab, openSettings: () => undefined }, { gallery, hatch });

    studioCommands.get("rabbits.open")!.run();
    studioCommands.get("rabbits.new")!.run();
    createActions.get("rabbits.new")!.run();

    const [openedGallery, firstHatch, secondHatch] = openTab.mock.calls.map(([ref]) => ref);
    expect(openedGallery).toMatchObject({ kind: "builtin", path: "__rabbits__" });
    expect(firstHatch).toMatchObject({ kind: "builtin", path: "__rabbit-hatch__", params: { hatchLaunch: "1" } });
    expect(secondHatch).toMatchObject({ kind: "builtin", path: "__rabbit-hatch__", params: { hatchLaunch: "2" } });
    expect(tabSurfaces.get("builtin:__rabbit-hatch__")).toMatchObject({ component: hatch, flag: "studio_v2_rabbits" });
    expect(rabbitsInitialView({ kind: "builtin", path: "__rabbit-hatch__" })).toBe("hatch");
  });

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
