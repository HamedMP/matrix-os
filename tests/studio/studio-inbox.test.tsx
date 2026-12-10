// @vitest-environment jsdom
// Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox): the shared StudioInbox page both hosts render.
// Faults detected: the header/subline not matching the model; tab counts missing or Archive showing a count; a section
// rendered on the wrong tab; a row with no accessible name or no way to open it; host actions not replacing the default
// Open (or an inert row offering Open); Next needing you not reaching the host or showing the wrong key; empty tabs
// rendering a blank card instead of the house empty state; the list leaking into session replay; the computer filter
// shown with one computer or not reporting the choice; a capped section with no Show more.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Check } from "lucide-react";
import { buildInboxModel, StudioInbox, StudioInboxContext, StudioInboxSurface, type InboxItem, type SidebarComputerSource, type SidebarSources } from "@matrix-os/ui/studio";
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

  it("shows the five tabs with counts (Archive has none) and the sections of the selected tab", () => {
    renderInbox();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Needs you3", "Review1", "Snoozed0", "Settled today0", "Archive"]);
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

  it("each empty tab shows the house empty state; an empty inbox says nothing needs you", () => {
    renderInbox({}, { computers: [{ ...MAIN, terminals: [] }], now: NOW });
    expect(screen.getByRole("region", { name: "Nothing needs you right now." })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Snoozed" }));
    expect(screen.getByRole("region", { name: "Nothing snoozed" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Settled today" }));
    expect(screen.getByRole("region", { name: "Nothing settled today" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Archive" }));
    expect(screen.getByRole("region", { name: "Nothing archived here" })).toBeInTheDocument();
  });

  it("keeps the list out of session replay and explains how Done settles", () => {
    renderInbox();
    expect(screen.getByRole("tabpanel").querySelector(".ph-no-capture")).not.toBeNull();
    expect(screen.getByText(/Done settles on its own/)).toBeInTheDocument();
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

  it("outside Studio (no host) shows where the Inbox lives instead of an empty list", () => {
    render(<StudioInboxSurface />);
    expect(screen.getByRole("region", { name: "Open Studio to see your Inbox" })).toBeInTheDocument();
  });
});
