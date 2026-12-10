// @vitest-environment jsdom
// Inbox per-row actions, item 3 (fid-files-office PR facts, 904d18b05b + 2dc5c68c80): each host asks its computer for
// the PR of every terminal's live-or-launch folder and every project root, and the sidebar sources carry it as `pr`.
// Faults detected: a terminal, agent or chat never getting its folder's PR (no Review shelf, no auto-settle on merge);
// the live folder ignored for the launch folder; the folder list rebuilt each render (a refetch every render); Open PR
// missing on a Review row or not reaching the host's external-link opener.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioInboxContext, StudioInboxSurface, sidebarPrFolders, useSidebarPrFacts, withSidebarPrFacts, type SidebarComputerSource, type SidebarSources } from "@matrix-os/ui/studio";
import { resetStudioPrFactsForTests, setStudioPrFactsLoader } from "../../packages/ui/src/source-control/pr-facts";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); resetStudioPrFactsForTests(); });

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const PR = (n: number, state: "open" | "merged" | "closed" = "open") => ({ state, number: n, title: `PR ${n}`, url: `https://github.com/acme/app/pull/${n}` });
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "app", name: "app", folder: "code/app" }, { id: "docs", name: "docs", folder: "code/docs" }],
  terminals: [
    // Launched in home, now in the app repo: the live folder wins.
    { id: "w:t1", title: "ux-pass", status: "working", cwd: "", currentFolder: "code/app/web", updatedAt: ago(20) },
    // No folder of its own: its project's root answers.
    { id: "w:t2", title: "docs-fix", status: "done", projectId: "docs", updatedAt: ago(30) },
  ],
};
const SOURCES: SidebarSources = {
  computers: [MAIN],
  agents: [{ computerId: "computer:main", nodeId: "n1", title: "reviewer", status: "working", terminalId: "w:t1" }],
  chats: [{ id: "c1", title: "Plan docs", status: "idle", computerId: "computer:main", projectId: "docs" }],
  now: NOW,
};

describe("PR facts on the sidebar sources", () => {
  it("asks for each terminal's live-or-launch folder and each project root, never home", () => {
    expect(sidebarPrFolders(MAIN)).toEqual(["code/app", "code/app/web", "code/docs"]);
  });

  it("maps a folder's PR onto its terminals, their agents and the project's chats", () => {
    const facts = new Map([["code/app/web", { ...PR(7), branch: "ux" }], ["code/docs", { ...PR(9, "merged"), branch: "fix" }], ["code/app", null]]);
    const out = withSidebarPrFacts(SOURCES, "computer:main", facts);
    expect(out.computers[0]!.terminals.map((t) => t.pr)).toEqual([
      { state: "open", url: "https://github.com/acme/app/pull/7" }, { state: "merged", url: "https://github.com/acme/app/pull/9" },
    ]);
    expect(out.agents?.[0]?.pr).toEqual({ state: "open", url: "https://github.com/acme/app/pull/7" });
    expect(out.chats?.[0]?.pr).toEqual({ state: "merged", url: "https://github.com/acme/app/pull/9" });
  });

  it("a Review row offers Open PR through the host's external-link opener; the folder list does not refetch per render", async () => {
    const loader = vi.fn(async (_computerId: string, folders: readonly string[]) => ({
      facts: folders.map((folder) => ({ folder, branch: "ux", pr: folder === "code/app/web" ? PR(7) : null })),
    }));
    setStudioPrFactsLoader(loader);
    const openExternal = vi.fn();
    function Host({ tick }: { tick: number }) {
      const sources = useSidebarPrFacts(SOURCES, "computer:main");
      return <StudioInboxContext.Provider value={{ sources, onOpen: vi.fn(), openExternal }}><span data-tick={tick} /><StudioInboxSurface /></StudioInboxContext.Provider>;
    }
    const view = render(<Host tick={0} />);
    const row = await screen.findByRole("listitem", { name: /ux-pass/ });
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: /ux-pass/ })).getByRole("button", { name: "Open PR" })).toBeInTheDocument());
    expect(row.closest("[data-section]")).toHaveAttribute("data-section", "review");
    fireEvent.click(within(screen.getByRole("listitem", { name: /ux-pass/ })).getByRole("button", { name: "Open PR" }));
    expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/app/pull/7");
    // Open stays next to it.
    expect(within(screen.getByRole("listitem", { name: /ux-pass/ })).getByRole("button", { name: "Open" })).toBeInTheDocument();
    const calls = loader.mock.calls.length;
    await act(async () => { view.rerender(<Host tick={1} />); });
    await act(async () => { view.rerender(<Host tick={2} />); });
    expect(loader.mock.calls.length).toBe(calls);
  });
});
