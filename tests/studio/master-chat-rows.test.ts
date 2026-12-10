// Outcome (5.1 `3060:17209`, t1jb call: no Pinned section): the owner reaches the master chat as a tab, never as a
// sidebar row, and that tab reads "Matrix · <scope>" with the globe glyph.
// Faults detected (fid-chat 25): the master chat listed under Chats as "Master chat" next to its own tab, and its
// tab labelled with the generic "Chat" title and glyph.
import { describe, expect, it } from "vitest";
import { Globe } from "lucide-react";
import { masterChatTabViews, withoutMasterChats } from "@matrix-os/ui/studio";

const masters = [
  { chatId: "chat_global", scope: "global", title: "Matrix · global", scopeLabel: "Master chat · sees every computer and project" },
  { chatId: "chat_main", scope: "computer:primary", title: "Matrix · Main computer", scopeLabel: "Master chat · Main computer" },
];

describe("master chats", () => {
  it("never list under Chats", () => {
    const chats = [{ id: "chat_global", title: "Master chat", status: "idle" as const }, { id: "c1", title: "Plan my week", status: "idle" as const }];
    expect(withoutMasterChats(chats, masters).map((chat) => chat.id)).toEqual(["c1"]);
    expect(withoutMasterChats(chats, [])).toBe(chats);
  });

  it("a tab showing a master chat takes its title and the globe; other tabs are unchanged", () => {
    const views = [{ id: "t1", title: "Chat", icon: null }, { id: "t2", title: "fix-ci", icon: null }];
    const chatIdOf = (id: string) => (id === "t1" ? "chat_global" : undefined);
    const [master, other] = masterChatTabViews(views, chatIdOf, masters);
    expect(master).toMatchObject({ id: "t1", title: "Matrix · global" });
    expect(master!.icon).toBe(Globe);
    expect(other).toBe(views[1]);
  });
});
