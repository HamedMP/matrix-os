// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWs5TestApp, seedChatMessages } from "../gateway/ws5/ws5-test-app.js";

vi.mock("../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => ({ subscribe: (_key: string, listener: (value: boolean) => void) => { listener(true); return () => {}; } }),
}));
const { useDesktopRecoveryFork, useDesktopRowFork } = await import("../../desktop/src/renderer/src/features/chat/use-desktop-row-fork.js");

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

// Fault (Greptile #4155): every click minted a new request id, so a retry after a lost response made a second fork.
it("retries a lost row fork with the same request id and gets the first fork back", async () => {
  await h.chats.create(h.owner(), { id: "chat_row_lost", clientRequestId: "req_row_lost", title: "Lost" });
  await seedChatMessages(h.fixture.db, "chat_row_lost", 4);
  const real = api() as unknown as { post(path: string, body: unknown): Promise<unknown> };
  const ids: string[] = [];
  let lose = true;
  const flaky = { ...(api() as object), post: async (path: string, body: unknown) => {
    if (path.endsWith("/fork")) ids.push((body as { clientRequestId: string }).clientRequestId);
    const response = await real.post(path, body);
    if (path.endsWith("/fork") && lose) { lose = false; throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }
    return response;
  } } as never;
  const opened = vi.fn();
  const { result } = renderHook(() => useDesktopRowFork(flaky, opened));
  await waitFor(() => expect(result.current.fork).not.toBeNull());
  act(() => { result.current.fork!({ chat: { id: "chat_row_lost" } }); });
  await waitFor(() => expect(result.current.error).not.toBeNull());
  act(() => { result.current.fork!({ chat: { id: "chat_row_lost" } }); });
  await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  const forks = await h.fixture.db.selectFrom("chats").select("id").where("title", "=", "Fork · Lost").execute();
  expect(forks).toHaveLength(1);
});

// Fault (Greptile #4226): the recovery action read the chat detail captured at first render (null before it loaded),
// so "Fork with another model" fell through to New chat; and a failed fork resolved, so the notice showed no error.
it("forks the chat as loaded now from the recovery action, and rejects when the fork fails", async () => {
  await h.chats.create(h.owner(), { id: "chat_recover", clientRequestId: "req_recover", title: "Locked" });
  await seedChatMessages(h.fixture.db, "chat_recover", 4);
  await h.chats.create(h.owner(), { id: "chat_recover_empty", clientRequestId: "req_recover_empty", title: "Empty" });
  const opened = vi.fn();
  type Detail = { record: { chat: { id: string } } } | null;
  const hook = renderHook(({ detail }: { detail: Detail }) => useDesktopRecoveryFork(api(), detail as never, opened), { initialProps: { detail: null as Detail } });
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const action = hook.result.current!;
  hook.rerender({ detail: { record: { chat: { id: "chat_recover" } } } });
  await act(async () => { await action(); });
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ chat: expect.objectContaining({ title: "Fork · Locked" }) }));
  hook.rerender({ detail: { record: { chat: { id: "chat_recover_empty" } } } });
  await expect(hook.result.current!()).rejects.toBeTruthy();
});
