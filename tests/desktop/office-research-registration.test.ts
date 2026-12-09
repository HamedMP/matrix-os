import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActions, railItems, studioCommands, tabSurfaces, visibleEntries } from "../../packages/ui/src/studio/registry/index.js";
import { createFixtureResearchClient, RESEARCH_FLAG } from "../../packages/ui/src/office-research/research-model";
import { registerResearchStudio } from "../../packages/ui/src/office-research/studio-registration";
import { registerResearchDesktopStudio } from "../../desktop/src/renderer/src/features/office/research-registrations";
import { registerResearchWebStudio } from "../../shell/src/components/office/research-registrations";

const host = () => ({ openTab: vi.fn(), openSettings: vi.fn() });
const root = path.resolve(__dirname, "../..");

afterEach(() => { tabSurfaces.clear(); studioCommands.clear(); railItems.clear(); createActions.clear(); });

describe("Research Studio registration (WS-10, 38.7)", () => {
  it("registers nothing while WS-7 research is unavailable", () => {
    const remove = registerResearchStudio(host(), { client: createFixtureResearchClient({ available: false }) });
    expect(tabSurfaces.get("builtin:__research__")).toBeUndefined();
    expect(studioCommands.get("research.new")).toBeUndefined();
    remove();
  });

  it("registers the tab and the ⌘K Research… command behind studio_v2_research", () => {
    const studio = host();
    const remove = registerResearchStudio(studio, { client: createFixtureResearchClient({ available: true }) });
    expect(tabSurfaces.get("builtin:__research__")).toMatchObject({ kind: "builtin", path: "__research__", flag: RESEARCH_FLAG });
    expect(visibleEntries(studioCommands.list(), () => false).some((c) => c.id === "research.new")).toBe(false);
    const command = visibleEntries(studioCommands.list(), (flag) => flag === RESEARCH_FLAG).find((c) => c.id === "research.new");
    expect(command?.title).toBe("Research…");
    command!.run();
    command!.run();
    const [first, second] = studio.openTab.mock.calls.map((call) => call[0]);
    expect(first).toMatchObject({ kind: "builtin", computerId: "local", path: "__research__" });
    expect(first.instance).toMatch(/^research-/);
    expect(second.instance).not.toBe(first.instance);
    expect(studio.openTab.mock.calls[0]![1]).toEqual({ title: "Research", focus: true });
    remove();
    expect(tabSurfaces.get("builtin:__research__")).toBeUndefined();
    expect(studioCommands.get("research.new")).toBeUndefined();
  });

  it("registering twice (HMR, two entry points) is a no-op", () => {
    const client = createFixtureResearchClient({ available: true });
    const first = registerResearchStudio(host(), { client });
    const second = registerResearchStudio(host(), { client });
    expect(tabSurfaces.list().filter((s) => s.id === "builtin:__research__")).toHaveLength(1);
    second();
    first();
  });

  it("Electron and Web hosts register only when their fixture flag says so", () => {
    const offDesktop = registerResearchDesktopStudio(host(), { flags: undefined, dev: true });
    const offWeb = registerResearchWebStudio(host(), { flags: undefined, dev: true });
    expect(tabSurfaces.get("builtin:__research__")).toBeUndefined();
    offDesktop(); offWeb();
    const onDesktop = registerResearchDesktopStudio(host(), { flags: "studio_v2,studio_v2_research_fixture", dev: false });
    expect(tabSurfaces.get("builtin:__research__")).toBeDefined();
    onDesktop();
    const onWeb = registerResearchWebStudio(host(), { flags: "all", dev: true });
    expect(studioCommands.get("research.new")).toBeDefined();
    onWeb();
  });

  it("each registration host adds exactly one Research call", () => {
    const desktop = readFileSync(path.join(root, "desktop/src/renderer/src/features/studio-registrations.ts"), "utf8");
    const web = readFileSync(path.join(root, "shell/src/components/studio/studio-registrations.ts"), "utf8");
    expect(desktop.match(/^registerResearchDesktopStudio\(host\);/gm)).toHaveLength(1);
    expect(desktop.match(/^import \{ registerResearchDesktopStudio \}/gm)).toHaveLength(1);
    expect(web.match(/^registerResearchWebStudio\(host\);/gm)).toHaveLength(1);
    expect(web.match(/^import \{ registerResearchWebStudio \}/gm)).toHaveLength(1);
  });
});
