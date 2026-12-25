import type { CanonicalChatRecord } from "@matrix-os/contracts";

import { applyChatChange, chatChangeFailureMessage, type ChatListPlace } from "@/lib/chat-changes";

const ACTIVE: ChatListPlace = { archived: false, insert: "anywhere" };
const ARCHIVED: ChatListPlace = { archived: true, insert: "never" };

function record(id: string, hour = 9, extra: Partial<CanonicalChatRecord> = {}, chat: Partial<CanonicalChatRecord["chat"]> = {}): CanonicalChatRecord {
  const at = `2026-10-08T${String(hour).padStart(2, "0")}:00:00.000Z`;
  return {
    chat: {
      id, ownerScope: { type: "personal", ownerId: "user_a" }, title: id, lifecycle: "active", attention: "none",
      revision: 3, messageCount: 4, createdAt: at, updatedAt: at, ...chat,
    },
    readState: { unread: false, markedUnread: false, version: 1, readThroughSeq: 4, latestIncomingSeq: 4 },
    ...extra,
  };
}
const ids = (chats: readonly CanonicalChatRecord[]) => chats.map(({ chat }) => chat.id);

const morning = record("chat_morning", 9);
const noon = record("chat_noon", 12);
const evening = record("chat_evening", 18);
const list = [evening, noon, morning];

describe("what a change does to a list of chats", () => {
  it("takes an archived chat out of the chats and leaves the archived list to be read again", () => {
    expect(ids(applyChatChange(list, { type: "archive", record: noon }, ACTIVE))).toEqual(["chat_evening", "chat_morning"]);
    expect(applyChatChange([morning], { type: "archive", record: noon }, ARCHIVED)).toEqual([morning]);
  });

  it("puts a restored chat back at its place by activity, not at the top", () => {
    const restored = applyChatChange([evening, morning], { type: "restore", record: noon }, ACTIVE);

    expect(ids(restored)).toEqual(["chat_evening", "chat_noon", "chat_morning"]);
    expect(ids(applyChatChange([noon], { type: "restore", record: noon }, ARCHIVED))).toEqual([]);
  });

  it("marks a restored chat active, so its menu offers Archive again", () => {
    const archived = record("chat_noon", 12, {}, { lifecycle: "archived", archivedAt: noon.chat.updatedAt });

    const [chat] = applyChatChange([], { type: "restore", record: archived }, ACTIVE);

    expect(chat!.chat.lifecycle).toBe("active");
    expect(chat!.chat.archivedAt).toBeUndefined();
  });

  it("does not put a restored chat after the last loaded page, where older chats are still missing", () => {
    const place: ChatListPlace = { archived: false, insert: "between" };

    expect(ids(applyChatChange([evening, noon], { type: "restore", record: morning }, place))).toEqual(["chat_evening", "chat_noon"]);
    expect(ids(applyChatChange([evening, morning], { type: "restore", record: noon }, place))).toHaveLength(3);
  });

  it("puts a restored chat only into its own project's list, and never into search results", () => {
    const inTrip = record("chat_noon", 12, { projectId: "proj_trip" });

    expect(applyChatChange([], { type: "restore", record: inTrip }, { ...ACTIVE, projectId: "proj_trip" })).toHaveLength(1);
    expect(applyChatChange([], { type: "restore", record: inTrip }, { ...ACTIVE, projectId: "proj_other" })).toHaveLength(0);
    expect(applyChatChange([], { type: "restore", record: inTrip }, { archived: false, insert: "never" })).toHaveLength(0);
  });

  it("does not list a chat twice when a read already brought it back", () => {
    expect(ids(applyChatChange(list, { type: "restore", record: noon }, ACTIVE))).toEqual(ids(list));
  });

  it("takes a deleted chat out of both lists", () => {
    expect(ids(applyChatChange(list, { type: "delete", record: noon, requestId: "req_1" }, ACTIVE))).toEqual(["chat_evening", "chat_morning"]);
    expect(applyChatChange([noon], { type: "delete", record: noon, requestId: "req_1" }, ARCHIVED)).toEqual([]);
  });

  it("shows a pin and a read mark at once, without touching the other chats", () => {
    const pinned = applyChatChange(list, { type: "pin", record: noon, pinned: true }, ACTIVE);
    expect(pinned[1]!.chat.userState?.pinned).toBe(true);
    expect(pinned[0]).toBe(evening);

    const unread = applyChatChange(list, { type: "read", record: noon, request: { type: "mark_unread" } }, ACTIVE);
    expect(unread[1]!.readState).toMatchObject({ unread: true, markedUnread: true });

    const read = applyChatChange(unread, {
      type: "read", record: unread[1]!, request: { type: "mark_read", throughSeq: 4, baseVersion: 1 },
    }, ACTIVE);
    expect(read[1]!.readState).toMatchObject({ unread: false, markedUnread: false });
  });

  it("keeps the old name until the server has taken the new one", () => {
    const change = { type: "rename", record: noon, title: "Lisbon" } as const;

    expect(applyChatChange(list, change, ACTIVE)).toBe(list);

    const answer = record("chat_noon", 12, {}, { title: "Lisbon", revision: 4 });
    const renamed = applyChatChange(list, change, ACTIVE, answer);
    expect(renamed[1]!.chat).toMatchObject({ title: "Lisbon", revision: 4 });
  });

  it("does not put an older answer's name over a newer one", () => {
    const newer = record("chat_noon", 12, {}, { title: "Porto", revision: 6 });
    const answer = record("chat_noon", 12, {}, { title: "Lisbon", revision: 4 });

    const [chat] = applyChatChange([newer], { type: "rename", record: noon, title: "Lisbon" }, ACTIVE, answer);

    expect(chat!.chat).toMatchObject({ title: "Porto", revision: 6 });
  });

  it("returns the same list when nothing in it changes, so rows are not drawn again", () => {
    expect(applyChatChange(list, { type: "pin", record: record("chat_other"), pinned: true }, ACTIVE)).toBe(list);
    expect(applyChatChange(list, { type: "delete", record: record("chat_other"), requestId: "req_1" }, ACTIVE)).toBe(list);
  });
});

describe("what a refusal says", () => {
  it("tells what to do about a chat that is working", () => {
    expect(chatChangeFailureMessage("archive", "busy")).toBe("This chat is working. Stop it first, then archive it.");
    expect(chatChangeFailureMessage("delete", "busy")).toBe("This chat is working. Stop it first, then delete it.");
    expect(chatChangeFailureMessage("archive", "agent")).toBe("This chat belongs to an agent, so it can’t be archived.");
    expect(chatChangeFailureMessage("delete", "agent")).toBe("This chat belongs to an agent, so it can’t be deleted.");
  });

  it("names a chat that is gone and a computer that did not answer, whatever was asked", () => {
    expect(chatChangeFailureMessage("pin", "not_found")).toBe("This chat no longer exists.");
    expect(chatChangeFailureMessage("rename", "offline")).toBe("Your computer did not answer. Check your connection and try again.");
  });

  it("otherwise says which change was not made", () => {
    expect(chatChangeFailureMessage("archive", "unavailable")).toBe("The chat could not be archived. Try again.");
    expect(chatChangeFailureMessage("restore", "conflict")).toBe("The chat could not be restored. Try again.");
  });
});
