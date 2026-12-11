import { expect, it } from "vitest";
import { sidebarChat } from "@desktop/renderer/src/features/studio/desktop-studio-chats";
import { webChats } from "@/components/studio/web-studio-model";
import { CanonicalChatNavigationItemSchema } from "@matrix-os/contracts";
import { DEFAULT_SIDEBAR_CONFIG, buildSidebarModel } from "@matrix-os/ui/studio";

const now = Date.parse("2026-12-11T13:45:00.000Z");
const chat = {
  id: "chat_action", title: "Fix parser", titleVersion: 1, revision: 1, messageCount: 1,
  lifecycle: "active", attention: "approval_required", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
};
const item = {
  chat, classification: { kind: "ordinary" }, persistence: "personal",
  readState: { readThroughSeq: 0, latestIncomingSeq: 0, markedUnread: false, unread: false, version: 0 },
  activeRun: { runId: "run_action", turnId: "cturn_action", status: "waiting_for_approval" },
};

function rows(action: unknown, run: unknown = item.activeRun) {
  const record = CanonicalChatNavigationItemSchema.parse({ ...item, activeRun: run ?? undefined, currentAction: action });
  return [sidebarChat(record, "computer:main", now), webChats([
    { id: chat.id, preview: chat.title, updatedAt: now, canonicalRecord: record },
  ], 50, now, "computer:main")[0]!];
}

it("projects the exact pending action separately from the Chat title on both hosts", () => {
  for (const row of rows({ runId: "run_action", kind: "approval", fileCount: 1 })) {
    expect(row).toMatchObject({ title: "Fix parser", status: "needs-you", currentAction: { state: "blocked", text: "Wants to edit 1 file" } });
  }
});

it("hides an action from an old run, a settled run or an older gateway on both hosts", () => {
  const action = { runId: "run_action", kind: "approval", fileCount: 1 };
  for (const row of [
    ...rows({ ...action, runId: "run_old" }), ...rows(action, null), ...rows(undefined),
    ...rows(action, { ...item.activeRun, status: "running" }),
  ]) expect(row).not.toHaveProperty("currentAction");
});

it("keeps the active Chat topic when either host projects its navigation into sidebar shelves", () => {
  for (const chat of rows({ runId: "run_action", kind: "approval", fileCount: 1 })) {
    const model = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, { computers: [], chats: [chat], now });
    expect(model.rows.find(row => row.type === "chat" && row.chat.id === chat.id))
      .toMatchObject({ chat: { title: "Fix parser", currentAction: { state: "blocked", text: "Wants to edit 1 file" } } });
  }
});
