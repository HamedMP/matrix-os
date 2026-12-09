// Outcome: the owner's master chats (5.1 `3060:17209`, WS-5 useMasterChats) appear first in the sidebar's Pinned
// section, above Chats, each opening its own chat.
// Faults detected: master chats missing from the sidebar (built but not mounted), a master chat listed among
// ordinary chats, a row that loses its chat id or title.
import { describe, expect, it } from "vitest";
import { buildSessionTree, masterChatTreeRows } from "@matrix-os/ui/studio";

const masters = [
  { chatId: "chat_global", scope: "global", title: "Matrix · global", scopeLabel: "Master chat · sees every computer and project" },
  { chatId: "chat_main", scope: "computer:primary", title: "Matrix · Main computer", scopeLabel: "Master chat · Main computer" },
];

describe("master chat rows", () => {
  it("become pinned rows above Chats, in the hook's order, keeping id and title", () => {
    const pinned = masterChatTreeRows(masters);
    expect(pinned.map((chat) => [chat.id, chat.title])).toEqual([["chat_global", "Matrix · global"], ["chat_main", "Matrix · Main computer"]]);
    const rows = buildSessionTree({ computers: [], selection: "all", pinned, chats: [{ id: "c1", title: "Plan my week", status: "idle" }] });
    expect(rows.map((row) => (row.type === "section" ? `section:${row.section}` : row.type === "chat" ? `${row.pinned ? "pin" : "chat"}:${row.chat.id}` : row.type)))
      .toEqual(["section:pinned", "pin:chat_global", "pin:chat_main", "section:chats", "chat:c1"]);
  });
});
