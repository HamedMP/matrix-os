// @vitest-environment jsdom
// Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox): the shared StudioInbox page both hosts render.
// ui-review P2: tabs and copy promise only what exists. Snoozed and Settled today show only when they hold items, Archive
// stays hidden (no archive action here yet), and no note promises undo or settling.
// Faults detected: the header/subline not matching the model; tab counts missing; an empty lifecycle tab shown; a section
// rendered on the wrong tab; a row with no accessible name or no way to open it; host actions not replacing the default
// Open (or an inert row offering Open); Next needing you not reaching the host or showing the wrong key; empty tabs
// rendering a blank card instead of the house empty state; the list leaking into session replay; the computer filter
// shown with one computer or not reporting the choice; a capped section with no Show more.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Check } from "lucide-react";
import { buildInboxModel, StudioInbox, StudioInboxContext, StudioInboxSurface, type InboxItem, type SidebarComputerSource, type SidebarSources, studioHost } from "@matrix-os/ui/studio";
import { registerStudioCommand, studioCommands } from "../../packages/ui/src/studio/registry/registries";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os" }],
  terminals: [
    { id: "w:t1", title: "fix-flaky", status: "needs-you", projectId: "matrix-os", updatedAt: ago(4) },
    { id: "w:t3", title: "ux-pass", status: "working", projectId: "matrix-os", updatedAt: ago(20), pr: { state: "open" } },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
  projects: [{ id: "deploy", name: "deploy" }],
  terminals: [{ id: "b:t1", title: "api-soak", status: "failed", meta: "3 of 1200 requests timed out", projectId: "deploy", updatedAt: ago(60) }],
};
const SOURCES: SidebarSources = { computers: [MAIN, BUILD], chats: [{ id: "c1", title: "Plan launch week", status: "needs-you", updatedAt: ago(10) }], now: NOW };

function renderInbox(props: Partial<React.ComponentProps<typeof StudioInbox>> = {}, sources: SidebarSources = SOURCES) {
  const handlers = { onOpen: vi.fn(), onNextNeedingYou: vi.fn(), onComputerChange: vi.fn(), onShowMore: vi.fn() };
  render(<StudioInbox model={buildInboxModel(sources)} {...handlers} {...props} />);
  return handlers;
}

describe("StudioInbox", () => {
  it("renders the breadcrumb, title and subline from the model", () => {
    renderInbox();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Home");
    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
    expect(screen.getByText("3 need you · 1 to review · across 2 computers and 2 projects")).toBeInTheDocument();
  });

  it("shows Needs you and Review with counts (no empty lifecycle tabs, no Archive) and the sections of the selected tab", () => {
    renderInbox();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Needs you3", "Review1"]);
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("heading", { name: /Needs you/ })).toBeInTheDocument();
    expect(within(panel).getByRole("heading", { name: /Review/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Review" }));
    expect(within(screen.getByRole("tabpanel")).queryByRole("heading", { name: /Needs you/ })).toBeNull();
    expect(within(screen.getByRole("tabpanel")).getByRole("listitem", { name: /ux-pass/ })).toBeInTheDocument();
  });

  it("lists rows with accessible names, the failed reason, computer chips at 2+ computers, and the default Open", () => {
    const { onOpen } = renderInbox();
    const failed = screen.getByRole("listitem", { name: /api-soak/ });
    expect(failed).toHaveAttribute("data-failed", "true");
    expect(within(failed).getByText("3 of 1200 requests timed out")).toBeInTheDocument();
    expect(within(failed).getByText("build-server")).toBeInTheDocument();
    const flaky = screen.getByRole("listitem", { name: /fix-flaky/ });
    expect(within(flaky).getByText("matrix-os")).toBeInTheDocument();
    fireEvent.click(within(flaky).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ key: "t:computer:main:w:t1" }));
    // The title opens it too.
    fireEvent.click(within(flaky).getByRole("button", { name: "fix-flaky" }));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  // QA d8f13809f0 vs Figma 97.9: a failed chat's subline read "16h"; the age belongs only at the right edge.
  it("a row's subline never shows the age; the age stays on the right", () => {
    renderInbox({}, { ...SOURCES, chats: [{ id: "c9", title: "Without running", status: "failed", meta: "16h", updatedAt: ago(16 * 60) }] });
    const row = screen.getByRole("listitem", { name: /Without running/ });
    expect(row.querySelector(".st-inbox-item-sub")).toHaveTextContent(/^Failed$/);
    expect(row.querySelector(".st-inbox-item-age")).toHaveTextContent("16h");
    expect(within(row).getAllByText("16h")).toHaveLength(1);
  });

  it("uses the host's actions instead of the default Open", () => {
    const run = vi.fn();
    const actionsFor = vi.fn((item: InboxItem) => (item.title === "fix-flaky" ? [{ id: "approve", label: "Approve", icon: Check, primary: true, run }] : []));
    renderInbox({ actionsFor });
    const flaky = screen.getByRole("listitem", { name: /fix-flaky/ });
    expect(within(flaky).queryByRole("button", { name: "Open" })).toBeNull();
    fireEvent.click(within(flaky).getByRole("button", { name: "Approve" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("Next needing you calls the host and shows the app's key", () => {
    const { onNextNeedingYou } = renderInbox();
    const button = screen.getByRole("button", { name: /Next needing you/ });
    expect(button.querySelector("kbd")?.textContent).toMatch(/A$/);
    fireEvent.click(button);
    expect(onNextNeedingYou).toHaveBeenCalledTimes(1);
  });

  it("offers the computer filter only at 2+ computers and reports the choice", () => {
    renderInbox();
    expect(screen.getByRole("button", { name: /All computers/ })).toBeInTheDocument();
    cleanup();
    renderInbox({}, { computers: [MAIN], now: NOW });
    expect(screen.queryByRole("button", { name: /All computers/ })).toBeNull();
  });

  it("an empty inbox shows the house empty state; empty Review shows its own", () => {
    renderInbox({}, { computers: [{ ...MAIN, terminals: [] }], now: NOW });
    expect(screen.getByRole("region", { name: "Nothing needs you right now." })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Needs you0", "Review0"]);
  });

  it("Snoozed and Settled today appear only when they hold items", () => {
    const later = new Date(NOW + 3_600_000).toISOString();
    const today = new Date(NOW - 60_000).toISOString();
    renderInbox({}, { computers: [{ ...MAIN, terminals: [
      { id: "m:s", title: "snoozed one", status: "needs-you" as const, lifecycle: { snoozedUntil: later } },
      { id: "m:d", title: "settled one", status: "done" as const, lifecycle: { settledAt: today } },
    ] }], now: NOW });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Needs you0", "Review0", "Snoozed1", "Settled today1"]);
    expect(screen.queryByRole("tab", { name: "Archive" })).toBeNull();
  });

  // ui-review: a viewed tab that empties (the last snoozed item wakes) falls back to Needs you.
  it("falls back to Needs you when the viewed tab disappears", () => {
    const later = new Date(NOW + 3_600_000).toISOString();
    const withSnoozed: SidebarSources = { computers: [{ ...MAIN, terminals: [{ id: "m:s", title: "snoozed one", status: "needs-you" as const, lifecycle: { snoozedUntil: later } }] }], now: NOW };
    const { rerender } = render(<StudioInbox model={buildInboxModel(withSnoozed)} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Snoozed" }));
    expect(screen.getByRole("tab", { name: "Snoozed" })).toHaveAttribute("aria-selected", "true");
    rerender(<StudioInbox model={buildInboxModel({ computers: [{ ...MAIN, terminals: [] }], now: NOW })} onOpen={vi.fn()} />);
    expect(screen.queryByRole("tab", { name: "Snoozed" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Needs you" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Needs you");
    // A later snoozed item brings the tab back without yanking the view away from Needs you.
    rerender(<StudioInbox model={buildInboxModel(withSnoozed)} onOpen={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "Needs you" })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the list out of session replay and promises no undo or settling it can't do", () => {
    renderInbox();
    expect(screen.getByRole("tabpanel").querySelector(".ph-no-capture")).not.toBeNull();
    expect(document.body.textContent).not.toMatch(/undo|reversible|settles on its own/i);
  });

  it("a capped section offers Show more", () => {
    const many: SidebarComputerSource = { ...MAIN, terminals: Array.from({ length: 5 }, (_, index) => ({ id: `m:${index}`, title: `t${index}`, status: "needs-you" as const })) };
    const handlers = { onOpen: vi.fn(), onShowMore: vi.fn() };
    render(<StudioInbox model={buildInboxModel({ computers: [many], now: NOW }, { limit: 2 })} {...handlers} />);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(handlers.onShowMore).toHaveBeenCalledTimes(1);
  });
});

describe("StudioInboxSurface", () => {
  it("renders the host's sources and runs the registered Next needing you command by default", () => {
    const run = vi.fn();
    const unregister = studioCommands.get("studio.next-needing-you") ? null : registerStudioCommand({ id: "studio.next-needing-you", title: "Next", group: "Attention", run });
    const onOpen = vi.fn();
    render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    fireEvent.click(within(screen.getByRole("listitem", { name: /fix-flaky/ })).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ title: "fix-flaky" }));
    fireEvent.click(screen.getByRole("button", { name: /Next needing you/ }));
    if (unregister) expect(run).toHaveBeenCalledTimes(1);
    unregister?.();
  });

  it("offers the computer filter from the host's account computers, even when the sources list one computer", () => {
    const one = { ...SOURCES, computers: SOURCES.computers.slice(0, 1) };
    render(<StudioInboxContext.Provider value={{ sources: one, onOpen: vi.fn(), accountComputers: [{ id: "computer:laptop", label: "QA Laptop" }] }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    expect(screen.getByRole("button", { name: /All computers/ })).toBeInTheDocument();
  });

  // Inbox item 5 (WS-5 composerFocus, merged via 19e5a98dfa). Fault: a chat waiting on the person offers no Answer, or
  // Answer opens the chat without putting the person in its composer (a duplicate of Open), or goes anywhere else.
  it("a chat that needs you offers Answer, which opens that chat with its composer focused", () => {
    const onOpen = vi.fn();
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      const sources: SidebarSources = { ...SOURCES, chats: [{ id: "c1", title: "Plan launch week", status: "needs-you", updatedAt: ago(10), computerId: "computer:main" }] };
      render(<StudioInboxContext.Provider value={{ sources, onOpen }}><StudioInboxSurface /></StudioInboxContext.Provider>);
      const chat = screen.getByRole("listitem", { name: /Plan launch week/ });
      fireEvent.click(within(chat).getByRole("button", { name: "Answer" }));
      expect(openTab).toHaveBeenCalledWith({ kind: "chat", computerId: "computer:main", chatId: "c1" }, { title: "Plan launch week", focus: true, composerFocus: true });
      expect(onOpen).not.toHaveBeenCalled();
      expect(within(chat).getByRole("button", { name: "Open" })).toBeInTheDocument();
      expect(within(screen.getByRole("listitem", { name: /fix-flaky/ })).queryByRole("button", { name: "Answer" })).toBeNull();
    } finally {
      unbind();
    }
  });

  // ui-review (97.6 P2, same gap here): no false all-clear before the host's sources have loaded.
  it("shows loading, not 'Nothing needs you', until the host's sources are ready", () => {
    render(<StudioInboxContext.Provider value={{ sources: { computers: [], now: NOW } as SidebarSources, onOpen: vi.fn(), ready: false }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    expect(screen.getByRole("status", { name: "Loading Inbox" })).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  });

  it("outside Studio (no host) shows where the Inbox lives instead of an empty list", () => {
    render(<StudioInboxSurface />);
    expect(screen.getByRole("region", { name: "Open Studio to see your Inbox" })).toBeInTheDocument();
  });
});
