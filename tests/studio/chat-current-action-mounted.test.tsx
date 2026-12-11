// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CanonicalChatNavigationItemSchema } from "@matrix-os/contracts";
import { buildSidebarModel, DEFAULT_SIDEBAR_CONFIG, StudioSidebar, type SidebarComputerSource } from "@matrix-os/ui/studio";
import { sidebarChat } from "@desktop/renderer/src/features/studio/desktop-studio-chats";
import { webChats } from "@/components/studio/web-studio-model";

const now = Date.parse("2026-12-11T13:45:00.000Z");
const at = new Date(now).toISOString();
const computerId = "computer:main";
const chatId = "chat_visible_action";
const title = "Fix parser";
const runId = "run_visible_action";
const main: SidebarComputerSource = {
  id: computerId, label: "Main", kind: "matrix", connection: "connected", projects: [], terminals: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["web", "electron"] as const)("shows and retires the canonical action in the mounted %s sidebar", (surface) => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const approvalLabel = "Wants to edit 1 file";
  const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space" as const, thenBy: "status" as const };
  const action = { runId, kind: "approval", fileCount: 1 };
  function sidebar(pending: boolean) {
    const record = CanonicalChatNavigationItemSchema.parse({
      chat: { id: chatId, title, titleVersion: 1, revision: pending ? 1 : 2, messageCount: 1, lifecycle: "active",
        attention: pending ? "approval_required" : "none", createdAt: at, updatedAt: at },
      classification: { kind: "ordinary" }, persistence: "personal",
      readState: { readThroughSeq: 0, latestIncomingSeq: 0, markedUnread: false, unread: false, version: 0 },
      ...(pending ? { activeRun: { runId, turnId: "cturn_visible_action", status: "waiting_for_approval" }, currentAction: action } : {}),
    });
    const chats = surface === "web" ? webChats([{ id: chatId, preview: title, updatedAt: now, canonicalRecord: record }], 50, now, computerId)
      : [sidebarChat(record, computerId, now)];
    const model = buildSidebarModel(config, { computers: [main], chats, now });
    return <StudioSidebar computers={[main]} rows={model.rows} groupBy={config.groupBy} thenBy={config.thenBy} selection="all" signedIn search=""
      onSearch={vi.fn()} split={0.4} onOpen={vi.fn()} onToggle={vi.fn()} onSelect={vi.fn()} />;
  }
  const view = render(sidebar(true));
  const active = screen.getByRole("treeitem", { name: /Fix parser/ });
  expect(active.id).toBe(`st-row-chat:${chatId}`);
  expect(within(active).getByText(approvalLabel).getAttribute("data-action")).toBe("blocked");
  expect(within(active).getByText(title)).toBeTruthy();
  view.rerender(sidebar(false));
  expect(within(screen.getByRole("treeitem", { name: /Fix parser/ })).queryByText(approvalLabel)).toBeNull();
});
