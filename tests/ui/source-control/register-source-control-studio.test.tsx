// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveTabSurface, RightPanelHost, rightPanelTabs, studioCommands, tabSurfaceMeta, tabSurfaces, visibleEntries,
} from "../../../packages/ui/src/studio/index.js";
import { registerWebSourceControlStudio } from "../../../shell/src/components/source-control/register-source-control-studio.js";
import { registerDesktopSourceControlStudio } from "../../../desktop/src/renderer/src/features/source-control/register-source-control-studio.js";

afterEach(() => { cleanup(); rightPanelTabs.clear(); tabSurfaces.clear(); studioCommands.clear(); });

const context = { computerId: "local", projectPath: null, activeTab: null, openFile: vi.fn() };
const ref = { kind: "builtin" as const, computerId: "local", path: "__source-control__" };

// Fault (P1 honesty, QA 3835b447f6): both hosts registered Source control with the FIXTURE port, so every owner's
// right panel opened on "Changes 3" with made-up files and live-looking Commit / Push / Open PR. Now each host
// registers the surfaces with the real gateway port: the focused project's own repo, never the fixture.
it.each([
  ["Web", registerWebSourceControlStudio],
  ["Electron", registerDesktopSourceControlStudio],
] as const)("registers Source control on %s with the real gateway port, never the fixture", async (host, register) => {
  const status = { branch: "main", base: null, ahead: 0, behind: 0, files: [{ path: "src/a.ts", status: "M", additions: 1, deletions: 0 }], truncated: false, hasRemote: false };
  const calls: string[] = [];
  if (host === "Web") {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { calls.push(String(url)); return new Response(JSON.stringify(status), { status: 200 }); }));
  } else {
    const { useConnection } = await import("../../../desktop/src/renderer/src/stores/connection.js");
    useConnection.setState({ runtimeSlot: "primary", api: { get: vi.fn(async (path: string) => { calls.push(path); return status; }), post: vi.fn() } as never });
  }
  const studioHost = { openTab: vi.fn(), openSettings: vi.fn() };
  register(studioHost);
  register(studioHost);
  expect(resolveTabSurface(ref)?.id).toBe("builtin:__source-control__");
  expect(studioCommands.list().filter((entry) => entry.id === "source-control.open")).toHaveLength(1);
  render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "computer:primary", projectPath: "/home/u/projects/demo/repo" }} />);
  expect((await screen.findAllByText(/a\.ts/)).length).toBeGreaterThan(0);
  expect(screen.queryByText("fix-ci · 2 ahead of main")).toBeNull();
  expect(calls.some((call) => call.includes("/api/studio/source-control/status?project=%2Fhome%2Fu%2Fprojects%2Fdemo%2Frepo"))).toBe(true);
  cleanup();
  // This Mac (Electron's local) and any computer the host can't reach get no port: no made-up data.
  render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "local", projectPath: "/Users/u/demo" }} />);
  expect(await screen.findByText("Source control isn't available on this computer.")).toBeTruthy();
  vi.unstubAllGlobals();
});

// Fault: the host's Agents inbox never reaches the Source control tab, so 3h.4 line comments can't be made;
// or a computer the inbox can't reach still shows a Comment action that goes nowhere.
it("offers line comments in the Source control tab only when the Agents inbox has a client for the computer", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const snapshot = [{ computerId: "local", nodes: { n1: { id: "n1", name: "fix-ci", harness: "claude", state: "live" } } }];
  const client = { reviewBatches: { create: vi.fn(), add: vi.fn(), get: vi.fn(), send: vi.fn() } };
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clientFor: (id: string) => (id === "local" ? client : null) };
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => createFixtureSourceControlPort(), { store: () => store as never });
  const Tab = resolveTabSurface(ref)!.component;
  const { unmount } = render(<Tab tabRef={ref} />);
  expect((await screen.findAllByRole("button", { name: /^Comment on line \d+$/ })).length).toBeGreaterThan(0);
  unmount();
  render(<Tab tabRef={{ ...ref, computerId: "elsewhere" }} />);
  // The page is the diff (its sidebar is the right panel's, 3h.1).
  await screen.findByRole("toolbar", { name: "Diff" });
  expect(screen.queryByRole("button", { name: /^Comment on line \d+$/ })).toBeNull();
});

// Fault (Figma 83.7 "Changes 3"): the right-panel strip never says how many files changed until the tab is opened,
// or the count goes stale after a commit.
it("shows the changed-file count after Changes, before and after the tab is opened", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort, SOURCE_CONTROL_PANEL_FIXTURE_STATUS } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const port = createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS });
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => port);
  const { fireEvent, waitFor } = await import("@testing-library/react");
  const { rerender } = render(<RightPanelHost tabId="other" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "count-a" }} />);
  // The strip is icon tabs (t1jb, Figma 3b.14): the tab is named "Changes" and its badge reads the count.
  await waitFor(() => expect(screen.getByRole("tab", { name: "Changes" }).textContent).toBe("3"));
  rerender(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "count-a" }} />);
  fireEvent.change(await screen.findByRole("textbox", { name: "Commit message" }), { target: { value: "Wait for close" } });
  fireEvent.click(screen.getByRole("button", { name: "Commit 3 files" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Changes" }).textContent).toBe(""));
});

// Fault (live QA, 3h.4): ⌘K "Source control" always opened on This Mac ("local"), which Web can't reach, so the
// Agents inbox had no client there and diff-line comments never appeared. It must open on the focused computer.
it("opens Source control from ⌘K on the focused computer, This Mac only when none is focused", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const { setActiveContext } = await import("../../../packages/ui/src/studio/registry/top-bar-slots.js");
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  registerSourceControlStudio(host, () => createFixtureSourceControlPort());
  const command = studioCommands.list().find((entry) => entry.id === "source-control.open")!;
  setActiveContext({ computerId: "computer:primary", projectId: null, tabId: null });
  command.run();
  expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__source-control__" }, { title: "Source control" });
  setActiveContext({ computerId: null, projectId: null, tabId: null });
  command.run();
  expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "local", path: "__source-control__" }, { title: "Source control" });
});

// Fault (live QA 3835b447f6, 3h.4): Studio names a Matrix computer `computer:<slot>`, but the Agents inbox keys it
// by `<slot>`, so the Web tab on `computer:primary` found no client and no diff line offered a Comment action.
it("finds the Agents inbox client of a Matrix computer by its slot", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const snapshot = [{ computerId: "primary", nodes: { n1: { id: "n1", name: "fix-ci", harness: "claude", state: "live" } } }];
  const client = { reviewBatches: { create: vi.fn(), add: vi.fn(), get: vi.fn(), send: vi.fn() } };
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clientFor: (id: string) => (id === "primary" ? client : null) };
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => createFixtureSourceControlPort(), { store: () => store as never });
  const Tab = resolveTabSurface(ref)!.component;
  render(<Tab tabRef={{ ...ref, computerId: "computer:primary" }} />);
  expect((await screen.findAllByRole("button", { name: /^Comment on line \d+$/ })).length).toBeGreaterThan(0);
});

// P1 follow-up (real git port): Changes and the Source control tab only ever show a project's real repo.
describe("Source control with a real port", () => {
  async function setupReal(projects: Array<{ name: string; path: string }> = []) {
    const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
    const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
    const { resetChangesCountsForTests } = await import("../../../packages/ui/src/source-control/changes-count.js");
    const { forgetSourceControlProjectsForTests } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
    resetChangesCountsForTests();
    forgetSourceControlProjectsForTests();
    const created: Array<string> = [];
    const createPort = vi.fn(({ projectPath }: { computerId: string; projectPath: string | null }) => {
      if (!projectPath) return null;
      created.push(projectPath);
      return createFixtureSourceControlPort();
    });
    registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, createPort, undefined, { listProjects: async () => projects });
    return { created };
  }

  // Fault: with no project focused, Changes guesses one (or shows the fixture) instead of saying so.
  it("asks for a project in Changes when none is focused, and shows no count", async () => {
    const { created } = await setupReal();
    render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "computer:primary", projectPath: null }} />);
    expect(await screen.findByText("Open a project to see its changes.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Changes" })).toBeTruthy();
    expect(created).toEqual([]);
  });

  it("reads the focused project's changes in Changes", async () => {
    const { created } = await setupReal();
    render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "computer:primary", projectPath: "/home/u/projects/demo/repo" }} />);
    expect(await screen.findByText("fix-ci · 2 ahead of main")).toBeTruthy();
    expect(created.every((path) => path === "/home/u/projects/demo/repo")).toBe(true);
  });

  // Fault: the Source control tab (which names only a computer) shows nothing useful or a made-up repo.
  it("opens the tab on the project Changes last showed, or lets the owner choose one", async () => {
    const { created } = await setupReal([{ name: "kiki", path: "/home/u/projects/kiki/repo" }]);
    const Tab = resolveTabSurface({ ...ref, computerId: "computer:primary" })!.component;
    const first = render(<Tab tabRef={{ ...ref, computerId: "computer:primary" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "kiki" }));
    expect(await screen.findByRole("toolbar", { name: "Diff" })).toBeTruthy();
    expect(created).toContain("/home/u/projects/kiki/repo");
    first.unmount();
    render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "computer:primary", projectPath: "/home/u/projects/demo/repo" }} />);
    await screen.findByText("fix-ci · 2 ahead of main");
    cleanup();
    render(<Tab tabRef={{ ...ref, computerId: "computer:primary" }} />);
    expect(await screen.findByRole("toolbar", { name: "Diff" })).toBeTruthy();
    expect(created.at(-1)).toBe("/home/u/projects/demo/repo");
  });
});

// Figma 3h.1 `3052:14429` (t1jb ruling): a file's diff opens as its own "<file> (diff)" tab, and while that tab is
// the active page the right panel's Source control tab is the 3h.1 sidebar (message box, Commit, Changes, Pull
// request); otherwise it is 83.7. Faults: the diff tab keeps its own right column, the panel never switches, the
// panel and the page disagree after a commit, or ⌘K opens a tab whose commit box is hidden.
describe("3h.1 diff tab and the right panel", () => {
  async function setup() {
    const { registerSourceControlStudio, forgetSourceControlProjectsForTests } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
    const { createFixtureSourceControlPort, SOURCE_CONTROL_PANEL_FIXTURE_STATUS } = await import("../../../packages/ui/src/source-control/source-control-port.js");
    const { resetChangesCountsForTests } = await import("../../../packages/ui/src/source-control/changes-count.js");
    resetChangesCountsForTests();
    forgetSourceControlProjectsForTests();
    const ports = new Map<string, ReturnType<typeof createFixtureSourceControlPort>>();
    const createPort = ({ projectPath }: { computerId: string; projectPath: string | null }) => {
      if (!projectPath) return null;
      if (!ports.has(projectPath)) ports.set(projectPath, createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS }));
      return ports.get(projectPath)!;
    };
    const host = { openTab: vi.fn(), openSettings: vi.fn(), openRightPanel: vi.fn() };
    registerSourceControlStudio(host, createPort);
    return { host };
  }
  const panelContext = { ...context, computerId: "computer:primary", projectPath: "/home/u/projects/demo/repo" };
  const panel = () => <RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={panelContext} />;

  it("opens '<file> (diff)' from Changes, and the panel is the 3h.1 sidebar only while that tab is active", async () => {
    const { host } = await setup();
    const first = render(panel());
    await screen.findByText("fix-ci · 2 ahead of main");
    fireEvent.click(screen.getByRole("button", { name: "packages/gateway/src/terminal/reconnect.ts" }));
    expect(host.openTab).toHaveBeenCalledTimes(1);
    const [diffRef, options] = host.openTab.mock.calls[0]!;
    expect(diffRef).toMatchObject({ kind: "builtin", computerId: "computer:primary", path: "__source-diff__" });
    // Figma 3h.1: a "(diff)" tab wears the file icon; the ⌘K Source control tab keeps the branch.
    const { FileText, GitBranch } = await import("lucide-react");
    expect(tabSurfaceMeta(diffRef).icon).toBe(FileText);
    expect(tabSurfaceMeta({ ...diffRef, path: "__source-control__", instance: undefined }).icon).toBe(GitBranch);
    expect(diffRef.instance).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
    expect(options).toEqual({ title: "reconnect.ts (diff)" });
    first.unmount();

    const Tab = resolveTabSurface(diffRef)!.component;
    const page = (active: boolean) => (
      <><div data-testid="page"><Tab tabId="t-diff" tabRef={diffRef} active={active} /></div><div data-testid="panel">{panel()}</div></>
    );
    const { rerender, getByTestId } = render(page(true));
    const sidebar = await within(getByTestId("panel")).findByRole("complementary", { name: "Source control" });
    expect(within(sidebar).getByText("No PR yet for fix-ci")).toBeTruthy();
    expect(within(sidebar).getByRole("textbox", { name: "Commit message" })).toBeTruthy();
    expect(within(getByTestId("page")).queryByRole("complementary", { name: "Source control" })).toBeNull();
    // The diff tab opens on its file: first, expanded, the other files collapsed (t1jb, Figma 3h.1).
    expect(await within(getByTestId("page")).findByText("const timer = deps.timer ?? setTimeout;", { exact: false })).toBeTruthy();
    const cards = [...getByTestId("page").querySelectorAll<HTMLElement>("[data-file]")];
    expect(cards.map((card) => card.dataset.file)).toEqual([
      "packages/gateway/src/terminal/reconnect.ts", "packages/gateway/src/terminal/reconnect.test.ts", "CHANGELOG.md",
    ]);
    expect(cards.map((card) => card.querySelector(".st-sc-card-toggle")?.getAttribute("aria-expanded"))).toEqual(["true", "false", "false"]);

    rerender(page(false));
    expect(await within(getByTestId("panel")).findByText("fix-ci · 2 ahead of main")).toBeTruthy();
    expect(within(getByTestId("panel")).queryByRole("complementary", { name: "Source control" })).toBeNull();
  });

  // Web keeps one window per built-in path, so a second "(diff)" open re-renders the same tab with a new ref.
  it("moves to the newly opened file when the same tab is reused for another diff", async () => {
    const { host } = await setup();
    const first = render(panel());
    await screen.findByText("fix-ci · 2 ahead of main");
    fireEvent.click(screen.getByRole("button", { name: "packages/gateway/src/terminal/reconnect.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "CHANGELOG.md" }));
    first.unmount();
    const [refA] = host.openTab.mock.calls[0]!;
    const [refB, optionsB] = host.openTab.mock.calls[1]!;
    expect(optionsB).toEqual({ title: "CHANGELOG.md (diff)" });
    expect(refB.instance).not.toBe(refA.instance);
    const Tab = resolveTabSurface(refA)!.component;
    const page = (tabRef: typeof refA) => <><Tab tabId="web-window" tabRef={tabRef} active /><div data-testid="panel">{panel()}</div></>;
    const { rerender, getByTestId } = render(page(refA));
    const sidebar = await within(getByTestId("panel")).findByRole("complementary", { name: "Source control" });
    await waitFor(() => expect(within(sidebar).getByRole("button", { name: "reconnect.ts" }).getAttribute("aria-current")).toBe("true"));
    rerender(page(refB));
    await waitFor(() => expect(within(getByTestId("panel")).getByRole("button", { name: "CHANGELOG.md" }).getAttribute("aria-current")).toBe("true"));
  });

  it("commits from the panel sidebar and the diff page shows the same result", async () => {
    await setup();
    const Tab = resolveTabSurface({ ...ref, computerId: "computer:primary" })!.component;
    const { forgetSourceControlProjectsForTests } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
    forgetSourceControlProjectsForTests();
    render(<>{panel()}</>);
    await screen.findByText("fix-ci · 2 ahead of main");
    cleanup();
    const { getByTestId } = render(<><div data-testid="page"><Tab tabId="t-sc" tabRef={{ ...ref, computerId: "computer:primary" }} active /></div><div data-testid="panel">{panel()}</div></>);
    const sidebar = await within(getByTestId("panel")).findByRole("complementary", { name: "Source control" });
    fireEvent.change(within(sidebar).getByRole("textbox", { name: "Commit message" }), { target: { value: "Wait for close" } });
    fireEvent.click(within(sidebar).getByRole("button", { name: "Commit 3 files" }));
    expect(await within(getByTestId("page")).findByText("No changes")).toBeTruthy();
  });

  // WS-3 projectFor (ee6e8927fb): while a diff tab is active the panel's Files and Search keep the diff's project.
  it("tells the right panel which project a diff tab belongs to, and nothing for a tab it can't place", async () => {
    const { host } = await setup();
    const { surfaceProjectFor } = await import("../../../packages/ui/src/studio/registry/registries.js");
    render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...panelContext, project: { id: null, slug: "demo" } }} />);
    await screen.findByText("fix-ci · 2 ahead of main");
    fireEvent.click(screen.getByRole("button", { name: "packages/gateway/src/terminal/reconnect.ts" }));
    const [diffRef] = host.openTab.mock.calls[0]!;
    expect(surfaceProjectFor(diffRef)).toBe("demo");
    expect(surfaceProjectFor({ ...diffRef, instance: "diff-unknown" })).toBeNull();
    expect(surfaceProjectFor({ ...diffRef, path: "__source-control__", instance: undefined })).toBeNull();
  });

  it("opens the right panel on Source control when ⌘K opens the tab", async () => {
    const { host } = await setup();
    studioCommands.list().find((entry) => entry.id === "source-control.open")!.run();
    expect(host.openTab).toHaveBeenCalledTimes(1);
    expect(host.openRightPanel).toHaveBeenCalledWith("changes");
  });
});
