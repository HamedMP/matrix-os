// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageActionBar } from "../../../packages/ui/src/chat/MessageActionBar.js";
import { FORK_FAILED, FORK_TOO_LARGE, useChatBranching } from "../../../packages/ui/src/chat/use-chat-branching.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp, seedChatMessages } from "../../gateway/ws5/ws5-test-app.js";

afterEach(cleanup);

// Fault: the bar drifts from the 34.12 order, or shows Fork while `chats.fork` is unavailable.
it("renders Fork · Rewind · Reply · Copy in order and omits actions without a handler", () => {
  render(<MessageActionBar onFork={() => {}} onRewind={() => {}} onReply={() => {}} copy={<button type="button">Copy</button>} />);
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Fork", "Rewind", "Reply", "Copy"]);
  cleanup();
  render(<MessageActionBar onReply={() => {}} />);
  expect(screen.queryByLabelText("Fork")).toBeNull();
  expect(screen.getByLabelText("Reply")).toBeTruthy();
  cleanup();
  const { container } = render(<MessageActionBar />);
  expect(container.innerHTML).toBe("");
});

// Fault: Studio can't show Figma 34.12's text labels because the buttons only carry icons.
// Side chat moved to the 5.12 turn menu (ChatTurnMenu), so the bar is exactly 34.12's Fork · Rewind · Reply · Copy.
it("carries a short visible label per action for the Studio toolbar, keeping the accessible names", () => {
  render(<MessageActionBar onFork={() => {}} onRewind={() => {}} onReply={() => {}} />);
  const labels = [...document.querySelectorAll("[data-testid=message-action-bar] .message-action-label")].map((n) => n.textContent);
  expect(labels).toEqual(["Fork", "Rewind", "Reply"]);
  expect(screen.getByRole("button", { name: "Rewind" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ask on the side" })).toBeNull();
});

it("is keyboard reachable, disables the busy action and announces its failure", () => {
  const onFork = vi.fn();
  render(<MessageActionBar onFork={onFork} busy="fork" error={FORK_FAILED} />);
  const fork = screen.getByLabelText("Fork") as HTMLButtonElement;
  expect(fork.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe(FORK_FAILED);
  expect(screen.getByRole("toolbar", { name: "Message actions" })).toBeTruthy();
});

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: "chat_ui_fork", clientRequestId: "req_ui_fork", title: "Release notes" });
  ids = await seedChatMessages(h.fixture.db, "chat_ui_fork", 6);
});
afterEach(async () => { await h?.destroy(); });

// Fault: the hook drops the fork result, or a retry after a lost response creates a second chat.
it("forks through the real routes and reuses its request id when retrying after a failure", async () => {
  let failNext = true;
  const request = vi.fn(async (path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => {
    const result = await h.request(path, method, body);
    // A lost response after the server committed: only the fork POST is affected.
    if (failNext && path.endsWith("/fork")) { failNext = false; throw Object.assign(new Error("lost"), { status: 503 }); }
    return result;
  });
  const client = createWs5ChatClient(request);
  const { result } = renderHook(() => useChatBranching({ client, chatId: "chat_ui_fork" }));
  await act(async () => { expect(await result.current.fork(ids[3]!)).toBeNull(); });
  expect(result.current.errorFor(ids[3]!)).toBe(FORK_FAILED);
  expect(result.current.errorFor(ids[1]!)).toBeNull();
  let forked: Awaited<ReturnType<typeof result.current.fork>> = null;
  await act(async () => { forked = await result.current.fork(ids[3]!); });
  expect(forked!.record.chat.title).toBe("Fork · Release notes");
  expect(forked!.copiedMessages).toBe(4);
  const bodies = request.mock.calls.filter((call) => String(call[0]).endsWith("/fork")).map((call) => (call[2] as { clientRequestId: string }).clientRequestId);
  expect(bodies[0]).toBe(bodies[1]);
  const forks = await h.fixture.db.selectFrom("chats").select("id").where("title", "=", "Fork · Release notes").execute();
  expect(forks).toHaveLength(1);
  await waitFor(() => expect(result.current.errorFor(ids[3]!)).toBeNull());
});

it("explains a too-large fork with the allowlisted sentence", async () => {
  const client = createWs5ChatClient(async () => { throw Object.assign(new Error("x"), { httpStatus: 413 }); });
  const { result } = renderHook(() => useChatBranching({ client, chatId: "chat_ui_fork" }));
  await act(async () => { await result.current.fork(ids[1]!); });
  expect(result.current.errorFor(ids[1]!)).toBe(FORK_TOO_LARGE);
  render(<MessageActionBar onFork={() => {}} error={result.current.errorFor(ids[1]!)} />);
  fireEvent.click(screen.getByLabelText("Fork"));
  expect(screen.getByRole("alert").textContent).toContain("Fork from an earlier reply");
});
