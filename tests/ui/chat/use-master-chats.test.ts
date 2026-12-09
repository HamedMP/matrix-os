// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { masterChatRow, useMasterChats } from "../../../packages/ui/src/chat/use-master-chats.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { h = await createWs5TestApp(); });
afterEach(async () => { await h.destroy(); });

// Fault (Figma 5.1): Studio's pinned slot has no master chat row, so the owner cannot reach the global Matrix chat.
it("ensures the global master and lists every master as a pinned row, global first", async () => {
  const client = createWs5ChatClient(h.request);
  await client.ensureMaster("project:matrix-os");
  const { result } = renderHook(() => useMasterChats(client, true));
  await waitFor(() => expect(result.current.map((row) => row.scope)).toEqual(["global", "project:matrix-os"]));
  expect(result.current[0]).toMatchObject({ title: "Matrix · global", scopeLabel: "Master chat · sees every computer and project" });
  expect(result.current[1]).toMatchObject({ title: "Matrix · matrix-os", scopeLabel: "Master chat · sees project matrix-os" });
  expect(result.current[0]!.chatId).toMatch(/^chat_/);
  // Ensure is idempotent: a second mount reuses the same global master.
  const again = renderHook(() => useMasterChats(client, true));
  await waitFor(() => expect(again.result.current[0]?.chatId).toBe(result.current[0]!.chatId));
});

// Fault: flags off or a failed load shows a broken row or leaks the server error.
it("returns no rows when off and fails closed on errors", async () => {
  const off = renderHook(() => useMasterChats(createWs5ChatClient(h.request), false));
  expect(off.result.current).toEqual([]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const failing = { ...createWs5ChatClient(h.request), ensureMaster: async () => { throw new Error("postgres connection refused"); } };
  const broken = renderHook(() => useMasterChats(failing, true));
  await waitFor(() => expect(warn).toHaveBeenCalled());
  expect(broken.result.current).toEqual([]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("postgres");
  warn.mockRestore();
});

it("labels computer masters by their computer", () => {
  expect(masterChatRow({ scope: "computer:main", chatId: "chat_x" })).toMatchObject({
    title: "Matrix · main", scopeLabel: "Master chat · sees main",
  });
});
