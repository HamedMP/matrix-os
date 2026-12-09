// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatReplyMeta, MessageActionBar, MessageCopyAction } from "@matrix-os/ui";

afterEach(() => { cleanup(); vi.useRealTimers(); });

// Fault: the 34.12 hover bar ends in Side chat instead of Copy, or Copy gives no feedback.
it("puts a labelled Copy last in the toolbar and confirms the copy", async () => {
  const onCopy = vi.fn(async () => {});
  render(<MessageActionBar onFork={() => {}} onRewind={() => {}} onReply={() => {}} copy={<MessageCopyAction onCopy={onCopy} />} />);
  const buttons = screen.getAllByRole("button");
  expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Fork", "Rewind", "Reply", "Copy"]);
  expect(buttons.at(-1)?.querySelector(".message-action-label")?.textContent).toBe("Copy");
  await act(async () => { fireEvent.click(buttons.at(-1)!); });
  expect(onCopy).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
});

it("says when a copy failed so the owner can retry", async () => {
  render(<MessageCopyAction onCopy={() => Promise.reject(new Error("denied"))} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
  expect(screen.getByRole("button", { name: "Copy failed, retry" })).toBeTruthy();
});

it("returns to Copy after the confirmation", async () => {
  vi.useFakeTimers();
  render(<MessageCopyAction onCopy={() => {}} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1_500); });
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
});

// Fault: 34.12 / 3b.3 reply meta ("Opus 5 · 14s") missing, or showing a dangling separator when one part is unknown.
it("shows the reply's model and duration, and only what is known", () => {
  const onCopy = vi.fn();
  const { container, rerender } = render(<ChatReplyMeta model="Opus 5" durationMs={14_000} onCopy={onCopy} />);
  expect(container.querySelector("[data-chat-reply-meta]")?.textContent).toBe("Opus 5 · 14s");
  fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
  expect(onCopy).toHaveBeenCalledTimes(1);
  rerender(<ChatReplyMeta model="Opus 5" />);
  expect(container.querySelector("[data-chat-reply-meta]")?.textContent).toBe("Opus 5");
  rerender(<ChatReplyMeta durationMs={72_000} />);
  expect(container.querySelector("[data-chat-reply-meta]")?.textContent).toBe("1m 12s");
  expect(screen.queryByRole("button", { name: "Copy reply" })).toBeNull();
  rerender(<ChatReplyMeta />);
  expect(container.innerHTML).toBe("");
});
