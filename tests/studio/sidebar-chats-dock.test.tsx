// @vitest-environment jsdom
// Outcome: Chats is its own section docked at the bottom of the sidebar (Figma 3b.2 `3036:826`), so chat
// history stays reachable however many terminals a computer has; the computer tree scrolls above it.
// Faults detected: Chats rendered after every session row (unreachable below 25+ terminals, fid-chat J3
// 05-resume-light), chats dropped when the session tree hits its row cap, a chat row that no longer opens.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSessionTree, type TreeComputer } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(cleanup);

const busy = (n: number): TreeComputer => ({
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "terminals", name: "Terminals", loose: true, sessions: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `terminal ${i}`, kind: "terminal" as const, status: "idle" as const })) }],
});
const chats = [{ id: "c1", title: "Plan my week", status: "idle" as const }, { id: "c2", title: "Research: OSC status", status: "done" as const }];

describe("Chats docked at the bottom of the sidebar", () => {
  it("with 200 terminals, the Chats section and its rows are rendered in their own list", async () => {
    const { StudioSidebar } = await import("@matrix-os/ui/studio");
    const computers = [busy(200)];
    const rows = buildSessionTree({ computers, selection: "all", chats });
    const onOpen = vi.fn();
    render(<StudioSidebar computers={computers} rows={rows} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={onOpen} onToggle={vi.fn()} />);
    const dock = screen.getByRole("tree", { name: "Chats" });
    expect(within(dock).getByText("Chats")).toBeInTheDocument();
    fireEvent.click(within(dock).getByText("Research: OSC status"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "chat", chat: expect.objectContaining({ id: "c2" }) }));
    const tree = screen.getByRole("tree", { name: "Sessions by computer" });
    expect(within(tree).queryByText("Plan my week")).toBeNull();
  });

  it("no chats still shows the Chats heading, so the section never disappears", async () => {
    const { StudioSidebar } = await import("@matrix-os/ui/studio");
    const computers = [busy(3)];
    render(<StudioSidebar computers={computers} rows={buildSessionTree({ computers, selection: "all" })} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    expect(within(screen.getByRole("tree", { name: "Chats" })).getByText("Chats")).toBeInTheDocument();
  });

  // fid-chat (3b.2 `3036:826`): the Chats header lacked Filter and +, and chat rows showed no age or status.
  // Slice 3 (Figma 97.2) moved the status to a mark at the row's right and dropped the meta text (age, "Done") from
  // item rows; the meta stays in the row's accessible name.
  it("the Chats header offers Filter and New chat, and chat rows end with their status mark (meta in the name only)", async () => {
    const { StudioSidebar } = await import("@matrix-os/ui/studio");
    const computers = [busy(3)];
    const onNewChat = vi.fn();
    const rows = buildSessionTree({ computers, selection: "all", chats: [{ id: "c1", title: "Plan my week", status: "idle", meta: "1h" }, { id: "c2", title: "Research", status: "done", meta: "Done" }] });
    render(<StudioSidebar computers={computers} rows={rows} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} onNewChat={onNewChat} />);
    const dock = screen.getByRole("tree", { name: "Chats" });
    fireEvent.click(within(dock).getByRole("button", { name: "Filter chats" }));
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search" }));
    fireEvent.click(within(dock).getByRole("button", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    expect(within(dock).queryByText("1h")).toBeNull();
    const research = within(dock).getByRole("treeitem", { name: "Research, Done" });
    expect(research.querySelector(".st-row-status .st-status")).toHaveAttribute("data-status", "done");
    expect(within(dock).getByRole("treeitem", { name: "Plan my week, 1h" })).toBeInTheDocument();
  });

  it("a session tree at its row cap still lists every chat", () => {
    const rows = buildSessionTree({ computers: [busy(10_050)], selection: "all", chats });
    expect(rows.filter((row) => row.type === "cap")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "chat").map((row) => (row.type === "chat" ? row.chat.id : ""))).toEqual(["c1", "c2"]);
  });
});
