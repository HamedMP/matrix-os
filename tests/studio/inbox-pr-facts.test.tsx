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
const CHECKOUT = { root: "worktrees/ux", repositoryRoot: "code/app", head: "1".repeat(40), githubRepository: "acme/app" };
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "app", name: "app", folder: "code/app" }, { id: "docs", name: "docs", folder: "code/docs" }],
  terminals: [
    // Launched in home, now in the app repo: the live folder wins.
    { id: "w:t1", title: "ux-pass", status: "working", cwd: "", currentFolder: "worktrees/ux/web", incarnation: "current", updatedAt: ago(20) },
    // A project association alone does not identify a checkout.
    { id: "w:t2", title: "docs-fix", status: "done", projectId: "docs", updatedAt: ago(30) },
    { id: "w:t3", title: "linked-no-pr", status: "idle", projectId: "app", currentFolder: "worktrees/no-pr", updatedAt: ago(15) },
  ],
};
const SOURCES: SidebarSources = {
  computers: [MAIN],
  agents: [
    { computerId: "computer:main", nodeId: "n1", title: "reviewer", status: "working", terminalId: "w:t1", incarnation: "current" },
    { computerId: "computer:main", nodeId: "n2", title: "earlier reviewer", status: "idle", terminalId: "w:t1", incarnation: "retired" },
  ],
  chats: [{ id: "c1", title: "Plan docs", status: "idle", computerId: "computer:main", projectId: "docs" }],
  now: NOW,
};

describe("PR facts on the sidebar sources", () => {
  it("asks for exact terminal folders, excluding project defaults and home", () => {
    expect(sidebarPrFolders(MAIN)).toEqual(["worktrees/no-pr", "worktrees/ux/web"]);
  });

  it("keeps a different checkout's PR out of Review and excludes a terminal's retired agent", () => {
    const facts = new Map([
      ["worktrees/ux/web", { checkout: CHECKOUT, branch: "ux", pr: PR(7) }],
      ["worktrees/no-pr", { checkout: { ...CHECKOUT, root: "worktrees/no-pr" }, branch: "no-pr", pr: null }],
      ["code/docs", { checkout: { ...CHECKOUT, root: "code/docs" }, branch: "fix", pr: PR(9, "merged") }],
      ["code/app", { checkout: { ...CHECKOUT, root: "code/app" }, branch: "main", pr: PR(11) }],
    ]);
    const out = withSidebarPrFacts(SOURCES, "computer:main", facts);
    expect(out.computers[0]!.terminals.map((t) => t.pr)).toEqual([
      { state: "open", url: "https://github.com/acme/app/pull/7" }, undefined, null,
    ]);
    expect(out.computers[0]!.terminals[2]).toMatchObject({ git: { branch: "no-pr", checkout: { root: "worktrees/no-pr" } } });
    expect(out.agents?.[0]?.pr).toEqual({ state: "open", url: "https://github.com/acme/app/pull/7" });
    expect(out.agents?.[1]?.pr).toBeUndefined();
    expect(out.chats?.[0]?.pr).toBeUndefined();
  });

  it("a Review row offers Open PR through the host's external-link opener; the folder list does not refetch per render", async () => {
    const loader = vi.fn(async (_computerId: string, folders: readonly string[]) => ({
      facts: folders.map((folder) => ({
        folder, checkout: folder === "worktrees/ux/web" ? CHECKOUT : { ...CHECKOUT, root: "worktrees/no-pr" },
        branch: folder === "worktrees/ux/web" ? "ux" : "no-pr", pr: folder === "worktrees/ux/web" ? PR(7) : null,
      })),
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
