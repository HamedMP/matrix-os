// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWs5TestApp, seedChatMessages } from "../gateway/ws5/ws5-test-app.js";

vi.mock("../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => ({ subscribe: (_key: string, listener: (value: boolean) => void) => { listener(true); return () => {}; } }),
}));
const { useDesktopRowFork } = await import("../../desktop/src/renderer/src/features/chat/use-desktop-row-fork.js");

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { h = await createWs5TestApp(); });
afterEach(async () => { await h?.destroy(); });
const api = () => ({
  get: (path: string) => h.request(path, "GET"), post: (path: string, body: unknown) => h.request(path, "POST", body),
  patch: (path: string, body: unknown) => h.request(path, "PATCH", body), delete: (path: string) => h.request(path, "DELETE"),
}) as never;

// Fault: Electron's row menu has no Fork, or a failed fork leaves the owner with no explanation.
it("forks a whole chat from the Electron row and explains a failure", async () => {
  await h.chats.create(h.owner(), { id: "chat_row_fork", clientRequestId: "req_row_fork", title: "Ship it" });
  await seedChatMessages(h.fixture.db, "chat_row_fork", 4);
  const opened = vi.fn();
  const { result } = renderHook(() => useDesktopRowFork(api(), opened));
  await waitFor(() => expect(result.current.fork).not.toBeNull());
  act(() => { result.current.fork!({ chat: { id: "chat_row_fork" } }); });
  await waitFor(() => expect(opened).toHaveBeenCalledWith(expect.objectContaining({ chat: expect.objectContaining({ title: "Fork · Ship it" }) })));
  await h.chats.create(h.owner(), { id: "chat_row_empty", clientRequestId: "req_row_empty", title: "Empty" });
  act(() => { result.current.fork!({ chat: { id: "chat_row_empty" } }); });
  await waitFor(() => expect(result.current.error).toBe("Couldn't fork this chat. Try again."));
});
