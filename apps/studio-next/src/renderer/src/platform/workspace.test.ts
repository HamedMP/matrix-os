import { beforeEach, describe, expect, it } from "vitest";
import { configureTakeoverRails, goBack, restoreTab, restoreWorkspace, useWorkspace } from "./workspace";

const tab = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "terminal", title: id, computer: "primary", params: { workspaceId: "w1", tabId: id }, ...extra });

describe("restoreWorkspace (session restore, 17.8)", () => {
  it("brings back the tabs, the active one, the rail and the panels", () => {
    const saved = { rail: "agents", tabs: [tab("a"), tab("b")], activeTabId: "b", sidebarOpen: false, rightPanel: "files", closed: [tab("c")], recent: [tab("b")] };
    const restored = restoreWorkspace(saved);
    expect(restored.rail).toBe("agents");
    expect(restored.tabs?.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(restored.activeTabId).toBe("b");
    expect(restored.sidebarOpen).toBe(false);
    expect(restored.rightPanel).toBe("files");
    expect(restored.closed?.map((entry) => entry.id)).toEqual(["c"]);
  });

  it("drops tabs that the shell could not have written, and never throws on garbage", () => {
    expect(restoreWorkspace("nope")).toEqual({});
    expect(restoreWorkspace(null)).toEqual({});
    const restored = restoreWorkspace({
      tabs: [tab("ok"), { id: "../etc", kind: "terminal", title: "x", computer: null, params: {} }, tab("deep", { params: { nested: { a: 1 } } }), tab("ok")],
      activeTabId: "missing",
    });
    expect(restored.tabs?.map((entry) => entry.id)).toEqual(["ok"]);
    // An active id that no longer exists falls back to the first tab.
    expect(restored.activeTabId).toBe("ok");
  });

  it("brings back the sidebar width, clamped, and skips a broken one", () => {
    expect(restoreWorkspace({ sidebarWidth: 340 }).sidebarWidth).toBe(340);
    expect(restoreWorkspace({ sidebarWidth: 4000 }).sidebarWidth).toBe(480);
    expect(restoreWorkspace({ sidebarWidth: "wide" })).not.toHaveProperty("sidebarWidth");
  });

  it("never restores design-fixture tabs into a real session", () => {
    expect(restoreTab(tab("fx", { params: { fixture: true } }))).toBeNull();
  });
});

describe("sidebar width", () => {
  beforeEach(() => useWorkspace.setState({ sidebarWidth: 260, sidebarOpen: true }));

  it("starts at the Figma width, clamps every set, and survives hiding the sidebar", () => {
    const state = () => useWorkspace.getState();
    expect(state().sidebarWidth).toBe(260);
    state().setSidebarWidth(352.4);
    expect(state().sidebarWidth).toBe(352);
    state().setSidebarWidth(10);
    expect(state().sidebarWidth).toBe(220);
    state().setSidebarWidth(310);
    state().toggleSidebar();
    state().toggleSidebar();
    expect(state().sidebarWidth).toBe(310);
  });
});

describe("workspace tabs", () => {
  beforeEach(() => useWorkspace.setState({ tabs: [], activeTabId: null, closed: [], recent: [] }));

  it("reopens the last closed tab with the same id and params (⌘⇧T)", () => {
    const { openTab, closeTab, reopenClosed } = useWorkspace.getState();
    openTab(tab("one"));
    openTab(tab("two"));
    closeTab("two");
    expect(useWorkspace.getState().tabs.map((entry) => entry.id)).toEqual(["one"]);
    expect(reopenClosed()).toBe("two");
    const state = useWorkspace.getState();
    expect(state.tabs.map((entry) => entry.id)).toEqual(["one", "two"]);
    expect(state.activeTabId).toBe("two");
    expect(state.tabs[1]?.params).toEqual({ workspaceId: "w1", tabId: "two" });
    expect(state.closed).toEqual([]);
    expect(useWorkspace.getState().reopenClosed()).toBeNull();
  });

  it("skips closed tabs whose session is gone (an ended terminal) when reopening", () => {
    const { openTab, closeTab } = useWorkspace.getState();
    openTab(tab("kept"));
    openTab(tab("ended"));
    closeTab("kept");
    closeTab("ended");
    expect(useWorkspace.getState().reopenClosed((entry) => entry.id !== "ended")).toBe("kept");
    expect(useWorkspace.getState().closed).toEqual([]);
  });

  it("keeps the most recently shown tabs first for the palette, even after they close", () => {
    const { openTab, activateTab, closeTab } = useWorkspace.getState();
    openTab(tab("a"));
    openTab(tab("b"));
    activateTab("a");
    closeTab("a");
    expect(useWorkspace.getState().recent.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("goes back through rail destinations and tabs, skipping tabs that closed", () => {
    while (goBack()) { /* drain history from earlier tests */ }
    const workspace = useWorkspace.getState();
    workspace.setRail("studio");
    workspace.openTab(tab("a"));
    workspace.openTab(tab("b"));
    useWorkspace.getState().setRail("agents");
    expect(goBack()).toBe(true);
    expect(useWorkspace.getState()).toMatchObject({ rail: "studio", activeTabId: "b" });
    useWorkspace.getState().closeTab("a");
    // "a" is gone, so Back skips it and lands where the app started this test.
    expect(goBack()).toBe(true);
    expect(useWorkspace.getState().activeTabId).not.toBe("a");
  });

  it("ignores no-op tab patches so a surface reporting the same status doesn't re-render the shell", () => {
    useWorkspace.getState().openTab({ ...tab("a"), status: "working" });
    const before = useWorkspace.getState().tabs;
    useWorkspace.getState().updateTab("a", { status: "working" });
    expect(useWorkspace.getState().tabs).toBe(before);
    useWorkspace.getState().updateTab("a", { status: "done" });
    expect(useWorkspace.getState().tabs).not.toBe(before);
  });
});

describe("rail destinations (one model for every page)", () => {
  beforeEach(() => {
    configureTakeoverRails(["agents", "settings"]);
    useWorkspace.setState({ rail: "studio", tabs: [], activeTabId: null, railTabs: {}, closed: [], recent: [] });
  });

  it("a page opens on its home, and Studio comes back to the work", () => {
    const work = useWorkspace.getState().openTab(tab("work"));
    useWorkspace.getState().setRail("brain");
    expect(useWorkspace.getState().activeTabId).toBeNull();
    const note = useWorkspace.getState().openTab(tab("note"));
    useWorkspace.getState().setRail("studio");
    expect(useWorkspace.getState().activeTabId).toBe(work);
    useWorkspace.getState().setRail("brain");
    expect(useWorkspace.getState().activeTabId).toBe(note);
  });

  it("clicking the active page goes to its home; a closed remembered tab falls back to home", () => {
    useWorkspace.getState().setRail("brain");
    const note = useWorkspace.getState().openTab(tab("note"));
    useWorkspace.getState().showRailHome("brain");
    expect(useWorkspace.getState().activeTabId).toBeNull();
    useWorkspace.getState().activateTab(note);
    useWorkspace.getState().setRail("studio");
    useWorkspace.getState().closeTab(note);
    useWorkspace.getState().setRail("brain");
    expect(useWorkspace.getState().activeTabId).toBeNull();
  });

  it("opening a tab from a takeover page shows it in Studio instead of hiding it under the page", () => {
    useWorkspace.getState().setRail("agents");
    const chat = useWorkspace.getState().openTab(tab("chat"));
    expect(useWorkspace.getState().rail).toBe("studio");
    expect(useWorkspace.getState().activeTabId).toBe(chat);
  });
});

describe("right panel tabs (3b.14)", () => {
  beforeEach(() => useWorkspace.setState({ rightPanel: null, lastRightPanel: null }));

  it("opens on the default (Files) first, then returns to the tab picked last", () => {
    const state = () => useWorkspace.getState();
    state().toggleRightPanel();
    expect(state().rightPanel).toBe("default");
    state().showRightPanel("verify.search");
    state().toggleRightPanel();
    expect(state().rightPanel).toBeNull();
    state().toggleRightPanel();
    expect(state().rightPanel).toBe("verify.search");
  });

  it("a strip click never closes the panel; a named toggle on the open tab does", () => {
    const state = () => useWorkspace.getState();
    state().showRightPanel("files");
    state().showRightPanel("files");
    expect(state().rightPanel).toBe("files");
    state().toggleRightPanel("files");
    expect(state().rightPanel).toBeNull();
  });

  it("restores the last tab only when it looks like a panel id", () => {
    expect(restoreWorkspace({ lastRightPanel: "verify.tests" }).lastRightPanel).toBe("verify.tests");
    expect(restoreWorkspace({ lastRightPanel: "../x" }).lastRightPanel).toBeNull();
  });
});
