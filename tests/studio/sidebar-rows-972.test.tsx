// @vitest-environment jsdom
// Sidebar slice 3 visuals (requests/sidebar-option-a.md "Slice 3 visuals"; Figma 97.2 `3617:2` vs QA d8f13809f0):
// shelf subheaders, item rows, the "Archive N" footer and collapsed rows' roll-ups, through the shared StudioSidebar both
// hosts render. Faults detected: a shelf subheader that is focusable, collapsible (a chevron) or missing its status
// glyph; an item row still leading with a status dot or showing its age; the right-side status mark missing or wrong
// for a status (needs-you, failed, working, review, idle, done); the Archive row shown with no archived items or not
// reaching the host; a collapsed header whose accessible name hides what it holds.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, StudioSidebar, withSidebarPrFacts, type SidebarChatSource, type SidebarComputerSource, type SidebarConfig, type SidebarGroupBy, type TreeComputer,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "factory" }],
  terminals: [
    { id: "w:needs", title: "needs", status: "needs-you", meta: "Needs you", projectId: "factory", updatedAt: ago(3) },
    { id: "w:failed", title: "failed", status: "failed", meta: "Failed", projectId: "factory", updatedAt: ago(4) },
    { id: "w:review", title: "review", status: "idle", meta: "2m", projectId: "factory", updatedAt: ago(2), pr: { state: "open" } },
    { id: "w:working", title: "working", status: "working", meta: "5m", projectId: "factory", updatedAt: ago(5), agent: "claude" },
    { id: "w:idle", title: "idle", status: "idle", meta: "2m", projectId: "factory", updatedAt: ago(2) },
    { id: "w:done", title: "done", status: "done", meta: "1h", projectId: "factory", updatedAt: ago(60) },
  ],
};
const CHATS: SidebarChatSource[] = [{ id: "c1", title: "Plan launch week", status: "working", meta: "19h", projectId: "factory", computerId: "computer:main" }];
const TREE: TreeComputer[] = [{ id: MAIN.id, label: MAIN.label, kind: MAIN.kind, connection: MAIN.connection, projects: [] }];

function renderSidebar(options: { config?: Partial<SidebarConfig>; collapsed?: Record<string, boolean>; archivedCount?: number; onOpenArchive?: () => void; computer?: SidebarComputerSource; chats?: readonly SidebarChatSource[] } = {}) {
  const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space" as const, thenBy: "status" as const, ...options.config };
  const model = buildSidebarModel(config, { computers: [options.computer ?? MAIN], chats: options.chats ?? CHATS, now: NOW }, { collapsed: options.collapsed ?? {} });
  const onToggle = vi.fn();
  const onOpen = vi.fn();
  render(
    <StudioSidebar computers={TREE} rows={model.rows} groupBy={config.groupBy as SidebarGroupBy} thenBy={config.thenBy} selection="all" signedIn search="" onSearch={vi.fn()} split={0.4}
      onOpen={onOpen} onToggle={onToggle} onSelect={vi.fn()} archivedCount={options.archivedCount} onOpenArchive={options.onOpenArchive} />,
  );
  return { onToggle, onOpen };
}

const row = (name: RegExp) => screen.getAllByRole("treeitem", { name }).find((el) => !el.hasAttribute("data-group"))!;

describe("shelf subheaders (Then by: Status)", () => {
  it("are quiet labels: no chevron, not focusable, not tree items, with the caption and count", () => {
    renderSidebar();
    const shelves = [...document.querySelectorAll<HTMLElement>("[data-shelf-header]")];
    expect(shelves.map((shelf) => shelf.getAttribute("data-shelf-header"))).toEqual(["needs-you", "review", "working", "idle", "done"]);
    for (const shelf of shelves) {
      expect(shelf.querySelector(".st-row-chevron")).toBeNull();
      const wrapper = shelf.closest('[role="presentation"]')!;
      expect(wrapper).not.toBeNull();
      expect(wrapper.hasAttribute("tabindex") || wrapper.querySelector("[tabindex]") !== null).toBe(false);
      expect(shelf.closest('[role="treeitem"]')).toBeNull();
    }
    const needs = shelves[0]!;
    expect(needs).toHaveTextContent("Needs you");
    expect(needs.querySelector(".st-group-count")).toHaveTextContent("2");
  });

  it("lead with the shelf's mark: orange dot, the PR glyph, the spinner, a grey dot, a green dot", () => {
    renderSidebar();
    const mark = (shelf: string) => document.querySelector(`[data-shelf-header="${shelf}"]`)!;
    expect(mark("needs-you").querySelector('.st-status[data-status="needs-you"]')).not.toBeNull();
    expect(mark("review").querySelector(".st-shelf-review")).not.toBeNull();
    expect(mark("working").querySelector('.st-status[data-status="working"]')).not.toBeNull();
    expect(mark("idle").querySelector('.st-status[data-status="idle"]')).not.toBeNull();
    expect(mark("done").querySelector('.st-status[data-status="done"]')).not.toBeNull();
  });

  it("arrow keys skip the shelf labels", () => {
    renderSidebar();
    const group = screen.getAllByRole("treeitem", { name: /^factory/ }).find((el) => el.hasAttribute("data-group"))!;
    fireEvent.click(group);
    fireEvent.keyDown(group, { key: "ArrowDown" });
    expect(row(/^needs/)).toHaveFocus();
    // ← from an item under a shelf goes to its group, not the label.
    fireEvent.keyDown(row(/^needs/), { key: "ArrowLeft" });
    expect(group).toHaveFocus();
  });
});

describe("item rows (Figma 97.2)", () => {
  it("renders a live Chat or terminal action beneath its title without substituting age or topic", () => {
    const computer = { ...MAIN, terminals: MAIN.terminals.map(terminal => terminal.id === "w:working" ? {
      ...terminal, title: "Build pipeline", agentSessionTitle: "Stabilize tests",
      currentAction: { text: "Running tests", state: "working" as const },
    } : terminal) };
    renderSidebar({ computer, chats: [{ ...CHATS[0]!, status: "needs-you", currentAction: { text: "Wants to edit 1 file", state: "blocked" } }] });
    const terminal = row(/^Build pipeline/);
    const chat = row(/^Plan launch week/);
    expect(within(terminal).getByText("Build pipeline")).toBeVisible();
    expect(terminal.querySelector(".st-row-detail")).toHaveTextContent("Stabilize tests · Running tests");
    expect(chat.querySelector(".st-row-detail")).toHaveTextContent("Wants to edit 1 file");
    expect(chat).toHaveAccessibleName(/Plan launch week.*Wants to edit 1 file/);
    expect(chat.querySelector(".st-row-detail")?.closest(".ph-no-capture")).toBe(chat);
    expect(terminal).not.toHaveTextContent("5m");
    expect(chat).not.toHaveTextContent("19h");
    expect(row(/^idle/).querySelector(".st-row-detail")).toBeNull();
  });

  it("shows a verified linked checkout and branch even without a PR, without borrowing project provenance", () => {
    const terminal = { ...MAIN.terminals[0]!, id: "w:linked", title: "Worktree shell", cwd: "projects/repo-fix/src", status: "idle" as const };
    const computer = { ...MAIN, terminals: [terminal] };
    const checkout = { root: "projects/repo-fix", repositoryRoot: "projects/repo", head: "a".repeat(40), githubRepository: "example/repo" };
    const sources = withSidebarPrFacts({ computers: [computer], chats: CHATS, now: NOW }, computer.id,
      new Map([["projects/repo-fix/src", { branch: "fix/scroll", checkout, pr: null }]]));
    renderSidebar({ computer: sources.computers[0], chats: sources.chats });
    const linked = row(/^Worktree shell/);
    expect(linked.querySelector(".st-row-detail")).toHaveTextContent("repo-fix · fix/scroll");
    expect(linked).not.toHaveAccessibleName(/in review/);
    expect(row(/^Plan launch week/).querySelector(".st-row-detail")).toBeNull();
  });

  it("lead with the kind or agent icon, show no age or status words, and end with the status mark", () => {
    renderSidebar();
    for (const name of [/^needs/, /^failed/, /^review/, /^working/, /^idle/, /^done/, /^Plan launch week/]) {
      const item = row(name);
      const label = item.querySelector(".st-row-label")!;
      // Nothing before the label but the kind/agent icon: no left status dot.
      const before = [...item.children].slice(0, [...item.children].indexOf(label));
      expect(before.some((el) => el.classList.contains("st-status")), String(name)).toBe(false);
      expect(before.length, String(name)).toBe(1);
      expect(item.querySelector(".st-row-meta"), String(name)).toBeNull();
      const mark = item.querySelector(".st-row-status")!;
      expect(mark, String(name)).not.toBeNull();
      expect(label.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING, String(name)).toBeTruthy();
    }
    expect(within(row(/^working/)).queryByText("5m")).toBeNull();
    expect(within(row(/^Plan launch week/)).queryByText("19h")).toBeNull();
  });

  it("the status mark follows the status: needs-you, failed, working, review (PR glyph), idle, done", () => {
    renderSidebar();
    const status = (name: RegExp) => row(name).querySelector(".st-row-status .st-status")?.getAttribute("data-status");
    expect(status(/^needs/)).toBe("needs-you");
    expect(status(/^failed/)).toBe("failed");
    expect(status(/^working/)).toBe("working");
    expect(status(/^idle/)).toBe("idle");
    expect(status(/^done/)).toBe("done");
    expect(row(/^review/).querySelector(".st-row-status .st-shelf-review")).not.toBeNull();
    // The accessible name still says what the mark shows.
    expect(row(/^failed/)).toHaveAccessibleName(/failed/);
    expect(row(/^review/)).toHaveAccessibleName(/in review/);
  });
});

describe("Archive N footer", () => {
  it("is absent without an archived count, or at 0", () => {
    renderSidebar();
    expect(screen.queryByRole("treeitem", { name: /^Archive/ })).toBeNull();
    cleanup();
    renderSidebar({ archivedCount: 0, onOpenArchive: vi.fn() });
    expect(screen.queryByRole("treeitem", { name: /^Archive/ })).toBeNull();
  });

  // ui-review (slice 3 nit): with nothing to open it on, the row would be a focusable dead tree item; it stays hidden.
  it("is absent when the host can't open the archive", () => {
    renderSidebar({ archivedCount: 41 });
    expect(screen.queryByRole("treeitem", { name: /^Archive/ })).toBeNull();
    expect(screen.queryByText("Archive")).toBeNull();
  });

  it("ends Live as a muted row that opens the archive", () => {
    const onOpenArchive = vi.fn();
    renderSidebar({ archivedCount: 41, onOpenArchive });
    const archive = screen.getByRole("treeitem", { name: "Archive, 41" });
    const items = within(screen.getByRole("tree")).getAllByRole("treeitem");
    expect(items.at(-1)).toBe(archive);
    expect(archive).toHaveTextContent("Archive41");
    fireEvent.click(archive);
    expect(onOpenArchive).toHaveBeenCalledTimes(1);
    archive.focus();
    fireEvent.keyDown(archive, { key: "Enter" });
    expect(onOpenArchive).toHaveBeenCalledTimes(2);
  });
});

describe("collapsed roll-up (ui-review)", () => {
  it("a collapsed group says what it hides in its accessible name, with no visible badge", () => {
    renderSidebar({ collapsed: { "g:space:proj:factory": true } });
    const group = screen.getByRole("treeitem", { name: "factory, collapsed, 1 needs you, 1 failed, 1 in review, 2 working, 1 idle, 1 done" });
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(group).not.toHaveTextContent("needs you");
    cleanup();
    renderSidebar();
    expect(screen.getAllByRole("treeitem", { name: "factory" }).some((el) => el.hasAttribute("data-group"))).toBe(true);
  });
});
