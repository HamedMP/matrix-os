import { describe, expect, it, vi } from "vitest";
import { createStudioHost, resolveTabSurface, sidebarPanes, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/index.js";
import { discoverTabRef, discoverViewFromRef, registerDiscoveryStudio } from "../../../packages/ui/src/discovery/studio-registration.js";
import { StudioTabRefSchema } from "../../../packages/contracts/src/studio/tab-ref.js";
import { teamSidebarGroups } from "../../../packages/ui/src/team/team-sidebar-groups.js";

describe("Discover in Studio", () => {
  const surface = () => null;
  const sidebar = () => null;

  it("registers the tab, commands and one Discovery group without claiming the Team pane", () => {
    const handle = createStudioHost();
    registerDiscoveryStudio(handle.host, { surface, sidebar });
    registerDiscoveryStudio(handle.host, { surface, sidebar });
    expect(resolveTabSurface(discoverTabRef())?.component).toBe(surface);
    expect(sidebarPanes.get("discovery")).toBeUndefined();
    expect(teamSidebarGroups.get("discovery")).toMatchObject({ component: sidebar, flag: "studio_v2_discover", order: 30 });
    const commands = studioCommands.list().filter((c) => c.id.startsWith("discover."));
    expect(commands.map((c) => c.flag)).toEqual(["studio_v2_discover", "studio_v2_discover"]);
    expect(visibleEntries(tabSurfaces.list(), () => false).some((s) => s.id === "builtin:__discover__")).toBe(false);
  });

  it("opens Discover through the host with a valid builtin ref, and carries the view in params", () => {
    const handle = createStudioHost();
    const openTab = vi.fn();
    handle.bind({ openTab, openSettings: vi.fn() });
    registerDiscoveryStudio(handle.host, { surface, sidebar });
    studioCommands.get("discover.open")!.run();
    expect(StudioTabRefSchema.safeParse(discoverTabRef("interviews")).success).toBe(true);
    expect(StudioTabRefSchema.safeParse(discoverTabRef("interviews", "org_2AaB123")).success).toBe(true);
    expect(discoverViewFromRef(discoverTabRef("interviews"))).toBe("interviews");
    expect(discoverViewFromRef({ ...discoverTabRef(), params: { view: "../../etc" } } as never)).toBe("programmes");
  });
});
