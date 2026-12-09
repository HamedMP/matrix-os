// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActions, railItems, studioCommands, tabSurfaces, visibleEntries } from "../../packages/ui/src/studio/registry/index.js";
import { createFixtureResearchClient, RESEARCH_FLAG } from "../../packages/ui/src/office-research/research-model";
import { registerResearchStudio } from "../../packages/ui/src/office-research/studio-registration";
import { registerOfficeResearchStudio as registerDesktop } from "../../desktop/src/renderer/src/features/office/research-registrations";
import { registerOfficeResearchStudio as registerWeb } from "../../shell/src/components/office/research-registrations";

const host = () => ({ openTab: vi.fn(), openSettings: vi.fn() });
const root = path.resolve(__dirname, "../..");
const client = createFixtureResearchClient({ delayMs: 0 });
const ref = { kind: "builtin" as const, computerId: "local", path: "__research__" };

/** A RegistryFlagLookup whose values the test flips, notifying subscribers like the PostHog-backed one. */
function fakeLookup(values: Record<string, boolean>) {
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    isFlagOn: (flag: string) => values[flag] === true,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    dispose: vi.fn(),
    set(flag: string, on: boolean) { values[flag] = on; version += 1; for (const listener of [...listeners]) listener(); },
  };
}
const CHAIN_ON = { studio_v2: true, studio_v2_office: true, studio_v2_research: true };

afterEach(() => { cleanup(); tabSurfaces.clear(); studioCommands.clear(); railItems.clear(); createActions.clear(); });

describe("Research Studio registration (WS-10, 38.7)", () => {
  it("registers nothing while WS-7 research is unavailable", () => {
    const remove = registerResearchStudio(host(), { client, available: false });
    expect(tabSurfaces.get("builtin:__research__")).toBeUndefined();
    expect(studioCommands.get("research.new")).toBeUndefined();
    remove();
  });

  it("registers the tab and the ⌘K Research… command behind studio_v2_research", () => {
    const studio = host();
    const remove = registerResearchStudio(studio, { client, available: true });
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

  it("the tab follows the whole flag chain: Office off hides it even with Research on", async () => {
    registerResearchStudio(host(), { client, available: true, flagLookup: fakeLookup({ ...CHAIN_ON, studio_v2_office: false }) });
    const Surface = tabSurfaces.get("builtin:__research__")!.component;
    render(createElement(Surface, { tabId: "t1", tabRef: ref, active: true }));
    expect(screen.getByText("This page isn't available")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Research" })).not.toBeInTheDocument();
  });

  it("the tab renders Research when every flag in the chain is on", async () => {
    registerResearchStudio(host(), { client, available: true, flagLookup: fakeLookup({ ...CHAIN_ON }) });
    const Surface = tabSurfaces.get("builtin:__research__")!.component;
    render(createElement(Surface, { tabId: "t1", tabRef: ref, active: true }));
    // The view loads lazily (its chunk stays out of the registration path).
    expect(await screen.findByRole("region", { name: "Research" }, { timeout: 10_000 })).toBeInTheDocument();
  });

  it("registering twice (HMR, two entry points) is a no-op", () => {
    const first = registerResearchStudio(host(), { client, available: true });
    const second = registerResearchStudio(host(), { client, available: true });
    expect(tabSurfaces.list().filter((s) => s.id === "builtin:__research__")).toHaveLength(1);
    second();
    first();
  });

  it("Electron and Web hosts register only when their fixture flag says so", () => {
    const offDesktop = registerDesktop(host(), { flags: undefined, dev: true });
    const offWeb = registerWeb(host(), { flags: undefined, dev: true });
    expect(tabSurfaces.get("builtin:__research__")).toBeUndefined();
    offDesktop(); offWeb();
    const onDesktop = registerDesktop(host(), { flags: "studio_v2,studio_v2_research_fixture", dev: false });
    expect(tabSurfaces.get("builtin:__research__")).toBeDefined();
    onDesktop();
    const onWeb = registerWeb(host(), { flags: "all", dev: true });
    expect(studioCommands.get("research.new")).toBeDefined();
    onWeb();
  });

  // P2-5: the registry checks a command's own flag and studio_v2 only, so Research gates ⌘K on its whole chain.
  for (const [name, register] of [["Electron", registerDesktop], ["Web", registerWeb]] as const) {
    it(`${name}: ⌘K Research… follows the whole flag chain, studio_v2_office included`, () => {
      const lookup = fakeLookup({ ...CHAIN_ON, studio_v2_office: false });
      const remove = register(host(), { flags: "studio_v2,studio_v2_research_fixture", dev: false, flagLookup: lookup });
      expect(tabSurfaces.get("builtin:__research__")).toBeDefined();
      expect(studioCommands.get("research.new")).toBeUndefined();
      lookup.set("studio_v2_office", true);
      expect(studioCommands.get("research.new")?.title).toBe("Research…");
      lookup.set("studio_v2_research", false);
      expect(studioCommands.get("research.new")).toBeUndefined();
      lookup.set("studio_v2_research", true);
      remove();
      expect(studioCommands.get("research.new")).toBeUndefined();
      lookup.set("studio_v2_office", false);
      lookup.set("studio_v2_office", true);
      expect(studioCommands.get("research.new")).toBeUndefined();
    });
  }

  it("each registration host adds exactly one import and one registerOfficeResearchStudio(host) call", () => {
    for (const file of ["desktop/src/renderer/src/features/studio-registrations.ts", "shell/src/components/studio/studio-registrations.ts"]) {
      const source = readFileSync(path.join(root, file), "utf8");
      expect(source.match(/^registerOfficeResearchStudio\(host\);/gm)).toHaveLength(1);
      expect(source.match(/^import \{ registerOfficeResearchStudio \}/gm)).toHaveLength(1);
    }
  });
});
