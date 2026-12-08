// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, renderHook, screen, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReplyChip } from "../../../packages/ui/src/chat/composer/ReplyChip.js";
import { sendWithWebReply, setWebReplyTarget, useWebReplyTarget, withWebReply } from "../../../shell/src/components/chat/web-reply-target.js";

afterEach(cleanup);

it("shows what the next message replies to and can be cancelled", () => {
  const onClear = vi.fn();
  render(<ReplyChip label={"Step 2:\n add a backoff helper"} onClear={onClear} />);
  expect(screen.getByTestId("reply-chip").textContent).toContain("Replying to “Step 2: add a backoff helper”");
  fireEvent.click(screen.getByLabelText("Cancel reply"));
  expect(onClear).toHaveBeenCalledOnce();
});

// Fault: the reply leaks into a later message, another chat, or a retry of an earlier send.
it("attaches the reply id to the next send in that chat only, once", () => {
  const view = renderHook(() => useWebReplyTarget("chat_a"));
  act(() => setWebReplyTarget("chat_a", { messageId: "msg_target", label: "x" }));
  expect(view.result.current).toEqual({ messageId: "msg_target", label: "x" });
  expect(withWebReply("chat_b", {})).toEqual({});
  expect(withWebReply("chat_a", { retrySubmission: {} as never })).toEqual({ retrySubmission: {} });
  let sent: ReturnType<typeof withWebReply>;
  act(() => { sent = withWebReply("chat_a", { clientRequestId: "req_1" }); });
  expect(sent!).toMatchObject({ clientRequestId: "req_1", replyToMessageId: "msg_target" });
  // Fault: a failed send drops the reply, so Send again sends an ordinary message.
  expect(view.result.current).toEqual({ messageId: "msg_target", label: "x" });
  act(() => { sent!.onAccepted?.(undefined); });
  expect(view.result.current).toBeNull();
  expect(withWebReply("chat_a", {})).toEqual({});
});

// Fault (Greptile #4163): a queued send or a prepared retry succeeded without calling onAccepted, so the reply stayed
// selected and the next message replied to the same message again.
it("clears the reply after any successful send, and keeps it after a failed one", async () => {
  const view = renderHook(() => useWebReplyTarget("chat_q"));
  act(() => setWebReplyTarget("chat_q", { messageId: "msg_q", label: "q" }));
  await act(async () => { expect(await sendWithWebReply("chat_q", {}, async () => false)).toBe(false); });
  expect(view.result.current).toEqual({ messageId: "msg_q", label: "q" });
  const seen: unknown[] = [];
  await act(async () => { await sendWithWebReply("chat_q", {}, async (options) => { seen.push(options?.replyToMessageId); return true; }); });
  expect(seen).toEqual(["msg_q"]);
  expect(view.result.current).toBeNull();
});
