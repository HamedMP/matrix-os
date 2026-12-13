// @vitest-environment jsdom
// Sidebar slice 5 (fid-shell; Figma 97.3 space page, 97.5 computer page): the shared pages a group header's ↗ opens as
// scoped tabs, their builtin surfaces (`__space__`, `__computer__`) and openers.
// Faults detected: breadcrumbs or header not naming the scope; items not under their shelf subheaders; a row with no
// accessible name, no Open, or an Open that doesn't reach the host's row opener; attention actions missing or acting on
// the wrong item; Show more not opening a capped shelf; the linked project's Open shown with no host opener (a dead
// button); a removed scope or an empty one rendering a blank card instead of the house empty state; the list leaking into
// session replay; stats or ports showing numbers no source reports; the computer page's space links not opening the
// space page; openers building refs the tab contract rejects or that two spaces share; the surfaces not registered; the
// ↗ predicate offering kinds no page exists for.
import React, { useLayoutEffect } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioTabRefSchema, type StudioSpace, type StudioSpaceMapHerdrInput, type StudioTabRef } from "@matrix-os/contracts/studio";
import {
  buildComputerPageModel, buildSpacePageModel, canOpenStudioScope, createStudioSpacesController, DEFAULT_SIDEBAR_CONFIG, openStudioComputerPage, openStudioScope, openStudioSpacePage,
  registerStudioBuiltins, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, StudioComputerPage, StudioComputerPageSurface, StudioScopePageContext,
  SidebarTree, StudioSpacePage, StudioSpacePageSurface, studioHost, studioScopeOpener, studioScopeToken, tabSurfaces,
  type SidebarComputerSource, type SidebarModelConfig, type SidebarRow, type SidebarSources, type StudioScopePageHost, type StudioSpacesSdk,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const CONFIG: SidebarModelConfig = { ...DEFAULT_SIDEBAR_CONFIG, thenBy: "status" };
const REF = { kind: "terminal" as const, computerId: "computer:main", workspaceId: "w", tabId: "t1", incarnation: "i1" };
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os", folder: "code/matrix-os" }],
  terminals: [
    { id: "w:t1", title: "worker-1", status: "needs-you", projectId: "matrix-os", updatedAt: ago(4), lifecycle: { item: REF } },
    { id: "w:t2", title: "gateway logs", status: "working", projectId: "matrix-os", updatedAt: ago(9) },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os" }],
  terminals: [{ id: "b:t1", title: "api-soak", status: "failed", meta: "exited 1", projectId: "matrix-os", updatedAt: ago(60) }],
};
const SOURCES: SidebarSources = { computers: [MAIN, BUILD], now: NOW };
const spaceModel = (sources = SOURCES) => buildSpacePageModel(CONFIG, sources, "proj:matrix-os");

describe("StudioSpacePage", () => {
  it("saves an adopted Herdr Space using its verified computer, session and space ID", async () => {
    const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
    const herdrSource = { kind: "herdr", computer, session: "work", spaceId: "s1" } as const;
    const saved: StudioSpace = {
      id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a", revision: 2, name: "Saved Factory",
      placement: { kind: "computer", computer }, source: herdrSource, linkedProject: null, color: null, pinned: false, updatedAt: new Date(NOW).toISOString(),
    };
    const mapHerdr = vi.fn(async (_input: StudioSpaceMapHerdrInput) => saved);
    const controller = createStudioSpacesController();
    controller.bind("owner", { list: async () => ({ spaces: [] }), mapHerdr } as unknown as StudioSpacesSdk);
    await controller.refresh();
    const herdr: SidebarSources = {
      ...SOURCES, ownerSpaces: { spaces: [], computers: { [MAIN.id]: computer } },
      computers: [{ ...MAIN, terminals: [{
        id: `tws_${"1".repeat(32)}:tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}`, title: "build", status: "working",
        herdrSession: "work", herdrSpaceId: "s1", herdrSpace: "Factory", herdrTabId: "t1", herdrTab: "build",
      }] }],
    };
    const openTab = vi.fn();
    const release = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      render(<StudioScopePageContext.Provider value={{ sources: herdr, ownerSpacesController: controller, onOpen: vi.fn(), openScope: vi.fn() }}>
        <StudioSpacePageSurface tabRef={{ kind: "builtin", computerId: "computer:main", path: STUDIO_SPACE_PAGE_PATH,
          params: { space: studioScopeToken("herdr:computer:main:work:s1") } }} />
      </StudioScopePageContext.Provider>);
      fireEvent.click(screen.getByRole("button", { name: "Save to Spaces" }));
      await waitFor(() => expect(mapHerdr).toHaveBeenCalledExactlyOnceWith({ source: herdrSource, name: "Factory" }, expect.anything()));
      expect(openTab).toHaveBeenCalledExactlyOnceWith({
        kind: "builtin", computerId: "local", path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken(`user:${saved.id}`) },
      }, { title: "Saved Factory" });
    } finally { release(); }
  });

  it("names the space in the breadcrumbs and header, and lists its items under shelves out of session replay", () => {
    render(<StudioSpacePage model={spaceModel()} onOpen={vi.fn()} />);
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs).toHaveTextContent("Home›Spaces›matrix-os");
    expect(within(crumbs).getByText("matrix-os")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1, name: "matrix-os" })).toBeInTheDocument();
    expect(screen.getByText("Space · 3 items on 2 computers · bound to matrix-os")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Items in matrix-os" });
    expect(list.closest(".ph-no-capture")).not.toBeNull();
    expect(within(list).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Needs you2", "Working1"]);
    const api = within(list).getByRole("listitem", { name: "api-soak, failed, build-server" });
    expect(within(api).getByText("build-server")).toBeInTheDocument();
  });

  it("opens a row through the host, and acts on its attention item", () => {
    const onOpen = vi.fn();
    const onAttention = vi.fn();
    render(<StudioSpacePage model={spaceModel()} onOpen={onOpen} onAttention={onAttention} />);
    const worker = screen.getByRole("listitem", { name: /^worker-1/ });
    fireEvent.click(within(worker).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "session", key: "t:computer:main:w:t1" }));
    fireEvent.click(within(worker).getByRole("button", { name: "worker-1" }));
    expect(onOpen).toHaveBeenCalledTimes(2);
    fireEvent.click(within(worker).getByRole("button", { name: "Archive" }));
    expect(onAttention).toHaveBeenCalledWith(REF, { type: "archive" });
    // A row with no attention item offers no attention actions.
    expect(within(screen.getByRole("listitem", { name: /^gateway logs/ })).queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("shows the linked project (Open only with a host opener), how items get in, and the settings", () => {
    const onOpenFolder = vi.fn();
    const { rerender } = render(<StudioSpacePage model={spaceModel()} onOpen={vi.fn()} />);
    const linked = screen.getByRole("region", { name: "Linked project" });
    expect(linked).toHaveTextContent("matrix-os");
    expect(linked).toHaveTextContent("2 computers");
    expect(within(linked).queryByRole("button")).toBeNull();
    rerender(<StudioSpacePage model={spaceModel()} onOpen={vi.fn()} onOpenFolder={onOpenFolder} />);
    fireEvent.click(within(screen.getByRole("region", { name: "Linked project" })).getByRole("button", { name: "Open project matrix-os" }));
    expect(onOpenFolder).toHaveBeenCalledWith({ computerId: "computer:main", path: "code/matrix-os" });
    expect(screen.getByRole("region", { name: "How items get here" })).toHaveTextContent("Repo ruleNew terminals started in ~/code/matrix-os, on any computer");
    const settings = screen.getByRole("region", { name: "Settings" });
    expect(settings).toHaveTextContent("Project space");
    expect(settings).toHaveTextContent("Any computer");
    expect(settings).toHaveTextContent("Not pinned");
  });

  it("uses the house empty states for a space that is gone and one with nothing live", () => {
    const { rerender } = render(<StudioSpacePage model={null} onOpen={vi.fn()} />);
    expect(screen.getByRole("region", { name: "This space is gone" })).toBeInTheDocument();
    rerender(<StudioSpacePage model={spaceModel({ ...SOURCES, computers: [{ ...MAIN, terminals: [] }, { ...BUILD, terminals: [] }] })} onOpen={vi.fn()} />);
    expect(screen.getByRole("region", { name: "Nothing live in matrix-os" })).toBeInTheDocument();
  });
});

describe("StudioComputerPage", () => {
  const model = () => buildComputerPageModel(CONFIG, SOURCES, "computer:main");

  it("names the computer, shows the facts it has and no made-up stats or ports", () => {
    render(<StudioComputerPage model={model()} onOpen={vi.fn()} />);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Home›Computers›Main computer");
    expect(screen.getByRole("heading", { level: 1, name: "Main computer" })).toBeInTheDocument();
    const health = screen.getByRole("region", { name: "Health" });
    expect(health).toHaveTextContent("ConnectionOnline");
    expect(health).toHaveTextContent("Terminals2");
    expect(health).toHaveTextContent("Needs you1");
    expect(health).not.toHaveTextContent(/CPU|Memory|Disk/);
    expect(screen.getByRole("region", { name: "Ports" })).toHaveTextContent("Not reported yet");
  });

  it("lists what runs here with space links, projects checked out and spaces with items here", () => {
    const onOpen = vi.fn();
    const onOpenSpace = vi.fn();
    render(<StudioComputerPage model={model()} onOpen={onOpen} onOpenSpace={onOpenSpace} />);
    const list = screen.getByRole("list", { name: "On Main computer" });
    expect(list.closest(".ph-no-capture")).not.toBeNull();
    const worker = within(list).getByRole("listitem", { name: /^worker-1/ });
    fireEvent.click(within(worker).getByRole("button", { name: "Space matrix-os" }));
    expect(onOpenSpace).toHaveBeenCalledWith("proj:matrix-os");
    expect(screen.getByRole("region", { name: "Projects checked out here" })).toHaveTextContent("matrix-os~/code/matrix-os");
    fireEvent.click(within(screen.getByRole("region", { name: "Spaces with items here" })).getByRole("button", { name: /matrix-os/ }));
    expect(onOpenSpace).toHaveBeenLastCalledWith("proj:matrix-os");
  });

  it("says a removed computer was removed", () => {
    render(<StudioComputerPage model={null} onOpen={vi.fn()} />);
    expect(screen.getByRole("region", { name: "This computer was removed" })).toBeInTheDocument();
  });
});

describe("scope page surfaces and openers", () => {
  const host = (extra: Partial<StudioScopePageHost> = {}): StudioScopePageHost => ({ sources: SOURCES, config: CONFIG, onOpen: vi.fn(), ...extra });
  const spaceRef: StudioTabRef = { kind: "builtin", computerId: "local", path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken("proj:matrix-os") } };
  const computerRef: StudioTabRef = { kind: "builtin", computerId: "computer:main", path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken("computer:main") } };

  it("registers both surfaces with the Studio builtins", () => {
    registerStudioBuiltins();
    expect(tabSurfaces.get(`builtin:${STUDIO_SPACE_PAGE_PATH}`)?.component).toBe(StudioSpacePageSurface);
    expect(tabSurfaces.get(`builtin:${STUDIO_COMPUTER_PAGE_PATH}`)?.component).toBe(StudioComputerPageSurface);
  });

  it("the openers open contract-valid scoped tabs through the bound host, one per scope", () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      openStudioSpacePage({ spaceId: "proj:matrix-os", title: "matrix-os" });
      openStudioSpacePage({ spaceId: "herdr:computer:main:work:s1", computerId: "computer:main" });
      openStudioComputerPage({ computerId: "computer:main", title: "Main computer" });
      openStudioComputerPage({ computerId: "node:abc" });
      expect(openTab.mock.calls.map(([ref]) => ref)).toEqual([
        spaceRef,
        { kind: "builtin", computerId: "computer:main", path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken("herdr:computer:main:work:s1") } },
        computerRef,
        { kind: "builtin", computerId: "local", path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken("node:abc") } },
      ]);
      expect(openTab.mock.calls.map(([, options]) => options?.title)).toEqual(["matrix-os", "s1", "Main computer", "Computer"]);
      for (const [ref] of openTab.mock.calls) expect(StudioTabRefSchema.safeParse(ref).success).toBe(true);
      openTab.mockClear();
      openStudioScope({ kind: "space", id: "proj:matrix-os" }, SOURCES);
      openStudioScope({ kind: "computer", id: "computer:build" }, SOURCES);
      expect(openTab.mock.calls.map(([ref, options]) => [ref.path, options?.title])).toEqual([[STUDIO_SPACE_PAGE_PATH, "matrix-os"], [STUDIO_COMPUTER_PAGE_PATH, "build-server"]]);
    } finally {
      unbind();
    }
  });

  it("offers ↗ only for scopes with a page, and the sidebar hides the rest (no dead buttons)", () => {
    expect(canOpenStudioScope({ kind: "space", id: "proj:x" })).toBe(true);
    expect(canOpenStudioScope({ kind: "computer", id: "computer:main" })).toBe(true);
    for (const kind of ["project", "folder", "status", "unsorted", "chats"] as const) expect(canOpenStudioScope({ kind, id: "x" })).toBe(false);
    const onOpenScope = vi.fn();
    const rows: SidebarRow[] = [
      { type: "group", key: "g:space", depth: 0, group: "space", label: "factory", collapsible: true, expanded: false, scope: { kind: "space", id: "proj:factory" } },
      { type: "group", key: "g:project", depth: 0, group: "project", label: "matrix-os", collapsible: true, expanded: false, scope: { kind: "project", id: "matrix-os" } },
      { type: "scope", key: "pin:project", depth: 1, scope: { kind: "project", id: "matrix-os" }, label: "matrix-os", kindLabel: "project" },
    ];
    render(<SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={900} onOpenScope={onOpenScope} canOpenScope={canOpenStudioScope} />);
    fireEvent.click(screen.getByRole("button", { name: "Open factory" }));
    expect(onOpenScope).toHaveBeenCalledWith({ kind: "space", id: "proj:factory" });
    expect(screen.queryByRole("button", { name: "Open matrix-os" })).toBeNull();
    // A pinned project scope with no page here does nothing when activated.
    fireEvent.click(screen.getByRole("treeitem", { name: "matrix-os, project" }));
    expect(onOpenScope).toHaveBeenCalledTimes(1);
  });

  // Hosts wire the ↗ through one opener: space and computer pages here, project and folder pages through fid-team's
  // folder page. Fault: a project/folder ↗ shown with no folder page opener, or with no known folder (a dead button), or
  // opening the wrong computer's folder.
  it("studioScopeOpener opens spaces and computers here, and projects and folders through the folder page when known", () => {
    const openFolder = vi.fn();
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      const withoutFolders = studioScopeOpener(SOURCES);
      expect(withoutFolders.canOpen({ kind: "project", id: "matrix-os" })).toBe(false);
      const opener = studioScopeOpener(SOURCES, { openFolder });
      expect(opener.canOpen({ kind: "space", id: "proj:matrix-os" })).toBe(true);
      expect(opener.canOpen({ kind: "project", id: "matrix-os" })).toBe(true);
      expect(opener.canOpen({ kind: "folder", id: "~/code/site" })).toBe(true);
      expect(opener.canOpen({ kind: "folder", id: "/etc" })).toBe(false);
      expect(opener.canOpen({ kind: "project", id: "unknown" })).toBe(false);
      expect(opener.canOpen({ kind: "unsorted", id: "unsorted" })).toBe(false);
      opener.open({ kind: "project", id: "matrix-os" });
      opener.open({ kind: "folder", id: "~" });
      expect(openFolder.mock.calls).toEqual([[{ computerId: "computer:main", path: "code/matrix-os" }], [{ computerId: "computer:main", path: "" }]]);
      opener.open({ kind: "computer", id: "computer:build" });
      expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ path: STUDIO_COMPUTER_PAGE_PATH }), { title: "build-server" });
    } finally {
      unbind();
    }
  });

  // ui-review P2: on a reload or a late remote snapshot the page must not claim the space/computer is gone before the
  // host's sources have arrived; it shows a loading state, then the page (or "gone" once loaded sources lack it).
  it("show loading, not 'gone', until the host's sources are ready", () => {
    const missing: StudioTabRef = { kind: "builtin", computerId: "local", path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken("computer:later") } };
    const { rerender } = render(<StudioScopePageContext.Provider value={host({ ready: false })}><StudioComputerPageSurface tabRef={missing} /></StudioScopePageContext.Provider>);
    expect(screen.getByRole("status", { name: "Loading computer" })).toBeInTheDocument();
    expect(screen.queryByText("This computer was removed")).toBeNull();
    rerender(<StudioScopePageContext.Provider value={host({ ready: false })}><StudioSpacePageSurface tabRef={{ ...spaceRef, params: { space: studioScopeToken("sp:later") } }} /></StudioScopePageContext.Provider>);
    expect(screen.getByRole("status", { name: "Loading space" })).toBeInTheDocument();
    expect(screen.queryByText("This space is gone")).toBeNull();
    rerender(<StudioScopePageContext.Provider value={host({ ready: true })}><StudioComputerPageSurface tabRef={missing} /></StudioScopePageContext.Provider>);
    expect(screen.getByText("This computer was removed")).toBeInTheDocument();
  });

  it("offer New terminal only where the host can start one", () => {
    const newTerminal = vi.fn();
    const { rerender } = render(<StudioScopePageContext.Provider value={host({ newTerminal, canStartTerminal: (id) => id === "computer:main" })}><StudioSpacePageSurface tabRef={spaceRef} /></StudioScopePageContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(newTerminal).toHaveBeenCalledWith({ computerId: "computer:main", folder: "code/matrix-os" });
    const buildRef: StudioTabRef = { kind: "builtin", computerId: "local", path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken("computer:build") } };
    rerender(<StudioScopePageContext.Provider value={host({ newTerminal, canStartTerminal: (id) => id === "computer:main" })}><StudioComputerPageSurface tabRef={buildRef} /></StudioScopePageContext.Provider>);
    expect(screen.getByRole("heading", { level: 1, name: "build-server" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New terminal" })).toBeNull();
  });

  it("creates a folder inline through the space's bound computer and parent, with no row left after success", async () => {
    const submit = vi.fn(async () => ({ ok: true as const, folder: "projects/customer/onboarding" }));
    const place = { computerId: "computer:build", parentFolder: "projects/customer" };
    const createActionsForSpace = vi.fn(() => ({
      folder: {
        bindingKey: "build-5", place, computerLabel: "build-server",
        mode: { id: "folder" as const, label: "Folder", placeholder: () => "new-folder", busyLabel: "Creating…", submit },
      },
    }));
    render(<StudioScopePageContext.Provider value={host({ createActionsForSpace })}><StudioSpacePageSurface tabRef={spaceRef} /></StudioScopePageContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = screen.getByRole("textbox", { name: "Folder name" });
    expect(input).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "onboarding" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(createActionsForSpace).toHaveBeenCalledWith("proj:matrix-os");
    expect(submit).toHaveBeenCalledExactlyOnceWith("onboarding", place, expect.any(AbortSignal));
  });

  it("cancels the inline space name without a write and restores the trigger's focus", () => {
    const submit = vi.fn();
    const place = { computerId: "computer:main", parentFolder: "" };
    const createActionsForSpace = () => ({
      space: {
        bindingKey: "main-7", place, computerLabel: "Main computer",
        mode: { id: "space" as const, label: "Space", placeholder: () => "space name", busyLabel: "Creating…", submit },
      },
    });
    render(<StudioScopePageContext.Provider value={host({ createActionsForSpace })}><StudioSpacePageSurface tabRef={spaceRef} /></StudioScopePageContext.Provider>);
    const trigger = screen.getByRole("button", { name: "New space" });
    fireEvent.click(trigger);
    const input = screen.getByRole("textbox", { name: "Space name" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Discard this" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
  });

  it("discards the inline draft when the same space page leaves the foreground", () => {
    const submit = vi.fn();
    const createActionsForSpace = () => ({
      space: {
        bindingKey: "main-7", place: { computerId: "computer:main", parentFolder: "" }, computerLabel: "Main computer",
        mode: { id: "space" as const, label: "Space", placeholder: () => "space name", busyLabel: "Creating…", submit },
      },
    });
    const tree = (active: boolean) => <StudioScopePageContext.Provider value={host({ createActionsForSpace })}><StudioSpacePageSurface tabRef={spaceRef} active={active} /></StudioScopePageContext.Provider>;
    const { rerender } = render(tree(true));
    fireEvent.click(screen.getByRole("button", { name: "New space" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Space name" }), { target: { value: "Unexpected draft" } });
    rerender(tree(false));
    rerender(tree(true));
    expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("aborts an in-flight create before the inactive page's layout effects run", () => {
    let signal: AbortSignal | undefined;
    let abortedInLayout: boolean | undefined;
    const submit = vi.fn((_name: string, _place: unknown, pending: AbortSignal) => {
      signal = pending;
      return new Promise<never>(() => undefined);
    });
    const createActionsForSpace = () => ({
      folder: {
        bindingKey: "main-7", place: { computerId: "computer:main", parentFolder: "code/matrix-os" }, computerLabel: "Main computer",
        mode: { id: "folder" as const, label: "Folder", placeholder: () => "new-folder", busyLabel: "Creating…", submit },
      },
    });
    function Tab({ active }: { active: boolean }) {
      useLayoutEffect(() => {
        if (!active) abortedInLayout = signal?.aborted;
      }, [active]);
      return <StudioScopePageContext.Provider value={host({ createActionsForSpace })}><StudioSpacePageSurface tabRef={spaceRef} active={active} /></StudioScopePageContext.Provider>;
    }
    const { rerender } = render(<Tab active />);
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Folder name" }), { key: "Enter" });
    expect(submit).toHaveBeenCalledOnce();
    rerender(<Tab active={false} />);
    expect(abortedInLayout).toBe(true);
  });

  it("render the host's pages from its sources, Show more in place, and say where they live without a host", () => {
    const chats = Array.from({ length: 8 }, (_, index) => ({ id: `c${index}`, title: `idea ${index}`, status: "idle" as const, projectId: "matrix-os", computerId: "computer:main", updatedAt: ago(30 + index) }));
    const sources = { ...SOURCES, chats };
    const { rerender } = render(<StudioScopePageContext.Provider value={host({ sources })}><StudioSpacePageSurface tabRef={spaceRef} /></StudioScopePageContext.Provider>);
    expect(screen.getByRole("heading", { level: 1, name: "matrix-os" })).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /^idea 7/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(screen.getByRole("listitem", { name: /^idea 7/ })).toBeInTheDocument();
    rerender(<StudioScopePageContext.Provider value={host()}><StudioComputerPageSurface tabRef={computerRef} /></StudioScopePageContext.Provider>);
    expect(screen.getByRole("heading", { level: 1, name: "Main computer" })).toBeInTheDocument();
    rerender(<StudioSpacePageSurface tabRef={spaceRef} />);
    expect(screen.getByRole("region", { name: "Open this space in Studio" })).toBeInTheDocument();
    rerender(<StudioComputerPageSurface tabRef={computerRef} />);
    expect(screen.getByRole("region", { name: "Open this computer in Studio" })).toBeInTheDocument();
  });
});

it("lets an owner edit the Space heading, cancel, and commit once at the displayed revision", async () => {
  const saved: StudioSpace = {
    id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a", revision: 2, name: "Release day",
    placement: { kind: "all" }, source: {kind:"created"}, linkedProject: null, color: null, pinned: false, updatedAt: new Date(NOW).toISOString(),
  };
  const update = vi.fn(async () => ({...saved,name:"Launch",revision:3}));
  const controller = createStudioSpacesController();
  controller.bind("owner", { list:async()=>({spaces:[saved]}), update } as unknown as StudioSpacesSdk);
  await controller.refresh();
  const sources = {...SOURCES,ownerSpaces:{spaces:[saved],computers:{}}};
  render(<StudioScopePageContext.Provider value={{sources, ownerSpacesController:controller,onOpen:vi.fn()}}>
    <StudioSpacePageSurface active tabRef={{kind:"builtin",computerId:"local",path:STUDIO_SPACE_PAGE_PATH,
      params:{space:studioScopeToken("user:"+saved.id)}}}/>
  </StudioScopePageContext.Provider>);
  const heading=within(screen.getByRole("heading",{name:"Release day"}));
  fireEvent.click(heading.getByText("Release day"));
  const input=screen.getByRole("textbox",{name:"Space name"});
  fireEvent.change(input,{target:{value:"Discard"}});
  fireEvent.keyDown(input,{key:"Escape"});
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"Release day"}));
  const next=screen.getByRole("textbox",{name:"Space name"});
  fireEvent.change(next,{target:{value:" Launch "}});
  fireEvent.keyDown(next,{key:"Enter"});
  fireEvent.blur(next);
  await waitFor(()=>expect(update).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledWith({id:saved.id,name:"Launch",baseRevision:2},expect.anything());
});
