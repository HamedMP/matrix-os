// @vitest-environment jsdom
// Figma 97.6 "Status lens · Needs you queue" (`3604:743`; 97.2 `3617:2`: "A status header opens a queue page"): in the
// Status lens each shelf header's ↗ opens that shelf's queue across computers as a builtin page (`__queue__`), with the
// Inbox's rows, actions and chips as cards.
// Faults detected: a Status lens shelf with no scope or no ↗ (or a ↗ for an unknown shelf); an opener building a ref the
// tab contract rejects, or titled wrong; the surface not registered with the Studio builtins; the queue listing items of
// another shelf, snoozed/archived/settled items, or one computer only; chips missing across computers; crumbs, title or
// tabs not matching 97.6 (Needs you and Review always); cards without the Inbox's actions (Open logs / Restart, Open) or
// their failure reason; a blank page instead of the house empty state; the list leaking into session replay.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioTabRefSchema, type AttentionItemRef, type AttentionState, type StudioTabRef } from "@matrix-os/contracts/studio";
import {
  buildQueueModel, buildSidebarModel, canOpenStudioScope, DEFAULT_SIDEBAR_CONFIG, isStudioQueuePageRef, openStudioScope, registerStudioBuiltins,
  STUDIO_QUEUE_PAGE_PATH, StudioInboxContext, StudioQueuePageSurface, studioHost, studioScopeOpener, tabSurfaces,
  type InboxTerminalOps, type SidebarSources, type StudioAttention, type StudioInboxHost,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const INC = `ti_${"b".repeat(32)}`;
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const SOURCES: SidebarSources = {
  computers: [
    { id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [{ id: "matrix-os", name: "matrix-os" }], terminals: [
      { id: "tws_a:tt_w1", title: "worker-1", status: "needs-you", projectId: "matrix-os", updatedAt: ago(2) },
      { id: "tws_a:tt_fix", title: "reconnect-fix", status: "working", updatedAt: ago(3) },
      { id: "tws_a:tt_ux", title: "ux-pass", status: "idle", updatedAt: ago(30), pr: { state: "open", url: "https://github.com/o/r/pull/3772" } },
      { id: "tws_a:tt_snz", title: "snoozed one", status: "needs-you", updatedAt: ago(5), lifecycle: { snoozedUntil: ago(-60) } },
      { id: "tws_a:tt_arc", title: "archived one", status: "needs-you", updatedAt: ago(5), lifecycle: { archivedAt: ago(10) } },
    ] },
    { id: "computer:build", label: "build-server", kind: "owned", connection: "connected", projects: [], terminals: [
      { id: "tws_b:tt_soak", title: "api-soak", status: "failed", incarnation: INC, exitCode: 1, updatedAt: ago(60) },
      { id: "tws_b:tt_logs", title: "gateway logs", status: "working", updatedAt: ago(1) },
    ] },
  ],
  now: NOW,
};

const queueRef = (shelf: string): StudioTabRef => ({ kind: "builtin", computerId: "local", path: STUDIO_QUEUE_PAGE_PATH, params: { shelf } });

describe("Status lens shelf scope", () => {
  it("each Status lens shelf header carries its status scope, and only known shelves can open", () => {
    const { rows } = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "status" }, SOURCES);
    const groups = rows.filter((row) => row.type === "group" && row.group === "status");
    expect(groups.map((row) => (row.type === "group" ? row.scope : null))).toEqual([
      { kind: "status", id: "needs-you" }, { kind: "status", id: "review" }, { kind: "status", id: "working" },
    ]);
    for (const id of ["needs-you", "review", "working", "idle", "done"]) expect(canOpenStudioScope({ kind: "status", id })).toBe(true);
    expect(canOpenStudioScope({ kind: "status", id: "snoozed" })).toBe(false);
    expect(studioScopeOpener(SOURCES).canOpen({ kind: "status", id: "review" })).toBe(true);
  });
});

describe("queue page opener and registration", () => {
  it("opens a contract-valid __queue__ tab titled with the shelf name, through the bound host", () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      openStudioScope({ kind: "status", id: "needs-you" }, SOURCES);
      studioScopeOpener(SOURCES).open({ kind: "status", id: "done" });
      openStudioScope({ kind: "status", id: "bogus" }, SOURCES);
      expect(openTab.mock.calls).toEqual([[queueRef("needs-you"), { title: "Needs you" }], [queueRef("done"), { title: "Done" }]]);
      for (const [ref] of openTab.mock.calls) {
        expect(StudioTabRefSchema.safeParse(ref).success).toBe(true);
        expect(isStudioQueuePageRef(ref)).toBe(true);
      }
    } finally {
      unbind();
    }
  });

  it("registers the queue surface with the Studio builtins", () => {
    registerStudioBuiltins();
    expect(STUDIO_QUEUE_PAGE_PATH).toBe("__queue__");
    expect(tabSurfaces.get(`builtin:${STUDIO_QUEUE_PAGE_PATH}`)?.component).toBe(StudioQueuePageSurface);
  });
});

describe("buildQueueModel", () => {
  it("lists one shelf's items across computers with chips, and leaves out snoozed and archived items", () => {
    const needs = buildQueueModel(SOURCES, { shelf: "needs-you" });
    expect(needs.label).toBe("Needs you");
    expect(needs.items.map((item) => [item.title, item.computerChip, item.failed])).toEqual([
      ["worker-1", "Main", false], ["api-soak", "build-server", true],
    ]);
    expect(needs.items[1]?.reason).toBe("Exited with code 1");
    expect(needs.total).toBe(2);
    expect(needs.computers).toBe(2);
    const working = buildQueueModel(SOURCES, { shelf: "working" });
    // Newest first outside Needs you and Review.
    expect(working.items.map((item) => item.title)).toEqual(["gateway logs", "reconnect-fix"]);
    expect(buildQueueModel(SOURCES, { shelf: "review" }).items.map((item) => item.title)).toEqual(["ux-pass"]);
    expect(needs.counts).toEqual({ "needs-you": 2, review: 1, working: 2, idle: 0, done: 0 });
  });

  it("tabs: shelves with items, Needs you and Review always, and the open shelf", () => {
    expect(buildQueueModel(SOURCES, { shelf: "needs-you" }).tabs.map((tab) => tab.id)).toEqual(["needs-you", "review", "working"]);
    expect(buildQueueModel(SOURCES, { shelf: "done" }).tabs.map((tab) => tab.id)).toEqual(["needs-you", "review", "working", "done"]);
  });

  it("drops chips when everything sits on one computer of a one-computer account", () => {
    const one: SidebarSources = { ...SOURCES, computers: [SOURCES.computers[0]!] };
    expect(buildQueueModel(one, { shelf: "working" }).items.map((item) => item.computerChip)).toEqual([undefined]);
  });
});

describe("StudioQueuePageSurface", () => {
  function mount(shelf: string, extra: Partial<StudioInboxHost> = {}) {
    const ops: InboxTerminalOps = { logs: vi.fn(), restart: vi.fn(), openTab: vi.fn() };
    const host: StudioInboxHost = { sources: SOURCES, onOpen: vi.fn(), terminalOps: (id) => (id === "computer:build" ? ops : null), ...extra };
    const view = render(<StudioInboxContext.Provider value={host}><StudioQueuePageSurface tabRef={queueRef(shelf)} /></StudioInboxContext.Provider>);
    return { host, view };
  }

  // ui-review P2: on reload the page must not claim an all-clear ("Nothing needs you") before the host's sources have
  // loaded; it shows loading until the host is ready. Nit: an unknown shelf opens Needs you, not a "go to Studio" note.
  it("shows loading, not an all-clear, until the host's sources are ready", () => {
    mount("needs-you", { ready: false, sources: { computers: [], now: 0 } as never });
    expect(screen.getByRole("status", { name: "Loading queue" })).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  });

  it("an unknown shelf opens the Needs you queue", () => {
    mount("sideways");
    expect(screen.getByRole("heading", { level: 1, name: "Needs you" })).toBeInTheDocument();
    expect(screen.queryByText("Open this queue in Studio")).toBeNull();
  });

  it("shows the 97.6 crumbs, title and tabs, and the shelf's cards out of session replay", () => {
    mount("needs-you");
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs).toHaveTextContent("Home›Status›Needs you");
    expect(screen.getByRole("heading", { level: 1, name: "Needs you" })).toBeInTheDocument();
    expect(screen.getByText("2 waiting on you · across 2 computers")).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Needs you2", "Review1", "Working2"]);
    const list = screen.getByRole("list", { name: "Needs you" });
    expect(list.closest(".ph-no-capture")).not.toBeNull();
    expect(within(list).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual([
      "worker-1, Main, 2m", "api-soak, failed, build-server, 1h",
    ]);
  });

  it("cards offer the Inbox's actions and context: the failure reason, Open logs, Restart and Open", () => {
    const { host } = mount("needs-you");
    const soak = screen.getByRole("listitem", { name: /^api-soak/ });
    expect(within(soak).getByText("Exited with code 1")).toBeInTheDocument();
    expect(within(soak).getByText("Failed")).toBeInTheDocument();
    expect(within(soak).getByRole("button", { name: "Open logs" })).toBeInTheDocument();
    expect(within(soak).getByRole("button", { name: "Restart" })).toBeInTheDocument();
    fireEvent.click(within(soak).getByRole("button", { name: "Open" }));
    expect(host.onOpen).toHaveBeenCalledWith(expect.objectContaining({ title: "api-soak" }));
    // A row with no host actions still offers Open (the Inbox's default).
    expect(within(screen.getByRole("listitem", { name: /^worker-1/ })).getByRole("button", { name: "Open" })).toBeInTheDocument();
  });

  it("switches shelves with its tabs, and shows the house empty state for an empty shelf", () => {
    mount("needs-you");
    fireEvent.click(screen.getByRole("tab", { name: /^Working/ }));
    expect(screen.getByRole("heading", { level: 1, name: "Working" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Home›Status›Working");
    cleanup();
    mount("done");
    expect(screen.getByRole("region", { name: "Nothing done yet" })).toBeInTheDocument();
  });

  it("shows today's resolved attention items without listing Archive", async () => {
    const ref: AttentionItemRef = { kind: "terminal", computerId: "computer:main", workspaceId: `tws_${"c".repeat(32)}`, tabId: `tt_${"c".repeat(32)}` };
    const completed: AttentionState = {
      item: ref, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: ago(3), settleReason: "visit", archivedAt: null, scopes: [], revision: 1, updatedAt: ago(3),
    };
    const sources: SidebarSources = {
      ...SOURCES,
      computers: SOURCES.computers.map((computer) => computer.id !== ref.computerId ? computer : ({
        ...computer,
        terminals: [...computer.terminals, { id: `${ref.workspaceId}:${ref.tabId}`, title: "Resolved review", status: "done", lifecycle: { settledAt: ago(3) } }],
      })),
    };
    const list = vi.fn<StudioAttention["list"]>()
      .mockResolvedValueOnce({ states: [completed], nextCursor: "next_page" })
      .mockResolvedValueOnce({ states: [], nextCursor: null });
    const set = vi.fn<StudioAttention["set"]>().mockResolvedValue({ ok: true, eventId: "00000000-0000-4000-8000-000000000001" });
    const attention: StudioAttention = { live: true, sources, counts: null, version: 1, list, set, undo: vi.fn(), settleDerived: vi.fn(), visitRow: vi.fn() };
    mount("needs-you", { attention, sources });

    const tab = await screen.findByRole("tab", { name: "Resolved today" });
    fireEvent.click(tab);
    const history = await screen.findByRole("list", { name: "Resolved today" });
    expect(history.closest(".ph-no-capture")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Needs you" })).toBeNull();
    const now = new Date();
    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    expect(list.mock.calls).toEqual([[{ shelf: "settled", since, limit: 50 }]]);
    expect(tab).toHaveTextContent(/^Resolved today$/);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByText("1", { selector: "[role=tab][data-tab-id=settled] .st-page-tab-count" });
    expect(list).toHaveBeenLastCalledWith({ shelf: "settled", since, limit: 50, cursor: "next_page" });
    fireEvent.click(within(history).getByRole("button", { name: "Unsettle" }));
    expect(set).toHaveBeenCalledWith(ref, { type: "unsettle" });
  });

  // Outside Studio (no host) it says where queues live; an unknown shelf inside Studio opens Needs you (test above).
  it("says where it lives without a Studio host", () => {
    render(<StudioQueuePageSurface tabRef={queueRef("needs-you")} />);
    expect(screen.getByRole("region", { name: "Open this queue in Studio" })).toBeInTheDocument();
  });
});
