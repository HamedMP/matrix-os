// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioTabKey, type StudioTabRef } from "@matrix-os/contracts/studio";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";
import { openStudioChatList, studioChatListRef, StudioChatListContext, StudioChatListSurface, type StudioChatListHost, type StudioChatListPage } from "../../packages/ui/src/studio/shell/StudioChatList";

afterEach(cleanup);

it("uses the Project identity even when two list tabs have the same title", () => {
  const tabs: StudioTabRef[] = [];
  const unbind = studioHost.bind({ openTab: (ref) => { tabs.push(ref); }, openSettings: vi.fn() });
  try {
    openStudioChatList({ kind: "project", projectId: "owner:p1" }, "matrix-os");
    openStudioChatList({ kind: "project", projectId: "owner:p2" }, "matrix-os");
    openStudioChatList({ kind: "all" });
    expect(new Set(tabs.map(studioTabKey)).size).toBe(3);
  } finally { unbind(); }
});

it("opens and selects each duplicate Chat ID on its own computer", async () => {
  const main = { kind: "chat", computerId: "computer:a", chatId: "same" } as const;
  const ci = { ...main, computerId: "computer:b" } as const;
  const open = vi.fn();
  const host: StudioChatListHost = {
    key: "owner:1", signal: new AbortController().signal, open,
    catalog: { computers: [{ id: main.computerId, label: "Main" }, { id: ci.computerId, label: "CI" }], projects: [] },
    read: vi.fn(async () => ({ rows: [
      { ref: main, title: "Main plan", computerLabel: "Main", status: "idle" },
      { ref: ci, title: "CI plan", computerLabel: "CI", status: "needs-you" },
    ] })),
    selectionActions: () => [{ id: "archive", label: "Archive", run: vi.fn() }],
  };
  render(<StudioChatListContext.Provider value={host}>
    <StudioChatListSurface tabRef={studioChatListRef({ kind: "all" })} active />
  </StudioChatListContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "CI plan" }));
  expect(open).toHaveBeenCalledExactlyOnceWith(ci);
  fireEvent.click(screen.getByRole("checkbox", { name: "Select CI plan" }));
  expect(screen.getByText("1 selected")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Select Main plan" })).not.toBeChecked();
  expect(within(screen.getByRole("tablist", { name: "Chats" })).getByRole("tab", { name: "All" })).toBeVisible();
});

it("retires the old Project query on scope changes and does not display its late results", async () => {
  const queued = Promise.withResolvers<StudioChatListPage>();
  const signals: AbortSignal[] = [];
  const host: StudioChatListHost = {
    key: "owner:1", signal: new AbortController().signal, open: vi.fn(),
    catalog: { computers: [], projects: [{ id: "owner:p1", label: "One" }, { id: "owner:p2", label: "Two" }] },
    read: (scope, _query, signal) => {
      signals.push(signal);
      return scope.kind === "project" && scope.projectId === "owner:p1" ? queued.promise : Promise.resolve({ rows: [], total: 0 });
    },
  };
  const page = (projectId: string) => <StudioChatListContext.Provider value={host}>
    <StudioChatListSurface tabRef={studioChatListRef({ kind: "project", projectId })} active />
  </StudioChatListContext.Provider>;
  const view = render(page("owner:p1"));
  expect(await screen.findByRole("heading", { name: "Chats in One" })).toBeVisible();
  view.rerender(page("owner:p2"));
  expect(signals[0]?.aborted).toBe(true);
  await act(async () => queued.resolve({ rows: [{ ref: { kind: "chat", computerId: "computer:a", chatId: "stale" }, title: "Old project chat", status: "idle" }] }));
  expect(screen.queryByRole("button", { name: "Old project chat" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Chats in Two" })).toBeVisible();
});
