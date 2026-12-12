// @vitest-environment jsdom
// Outcome: tab activation focuses asynchronous content and keeps focus through a terminal DOM move.
// Faults: the old 60-frame retry stops before content arrives; reparenting a focused textarea blurs it.
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import React, { StrictMode, type ReactNode } from "react";
import { useFocusActivePane } from "@desktop/renderer/src/features/studio/desktop-studio-hooks";

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function panel() {
  const shell = document.createElement("div");
  shell.className = "st-tab-panels";
  const content = document.createElement("div");
  content.setAttribute("role", "tabpanel");
  content.setAttribute("aria-labelledby", "st-tab-chat");
  shell.append(content);
  document.body.append(shell);
  return content;
}

it("focuses content that arrives after the original frame retry budget", async () => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  const content = panel();
  renderHook(() => useFocusActivePane("chat"));
  const input = document.createElement("textarea");
  act(() => { content.append(input); });
  await waitFor(() => expect(document.activeElement).toBe(input));
});

it("focuses a chat composer instead of its hidden file attachment input", () => {
  const content = panel();
  const file = document.createElement("input");
  file.type = "file";
  file.className = "sr-only";
  file.setAttribute("aria-label", "Choose files");
  const composer = document.createElement("div");
  composer.contentEditable = "true";
  composer.setAttribute("contenteditable", "true");
  content.append(file, composer);
  renderHook(() => useFocusActivePane("chat"));
  expect(document.activeElement).toBe(composer);
});

it("returns keyboard focus to the selected split pane instead of the first input in the tab", async () => {
  const content = panel();
  const first = document.createElement("section");
  first.dataset.pane = "left";
  const otherInput = document.createElement("textarea");
  first.append(otherInput);
  const selected = document.createElement("section");
  selected.dataset.pane = "right";
  selected.dataset.focused = "true";
  content.append(first, selected);
  renderHook(() => useFocusActivePane("chat"));
  expect(document.activeElement).not.toBe(otherInput);
  const selectedInput = document.createElement("textarea");
  act(() => { selected.append(selectedInput); });
  await waitFor(() => expect(document.activeElement).toBe(selectedInput));
});

it("restores an input moved into the terminal presentation stage without stealing a later field", async () => {
  const content = panel();
  const input = document.createElement("textarea");
  content.append(input);
  const { unmount } = renderHook(() => useFocusActivePane("chat"));
  expect(document.activeElement).toBe(input);
  const stage = document.createElement("div");
  act(() => { content.append(stage); stage.append(input); input.blur(); });
  await waitFor(() => expect(document.activeElement).toBe(input));
  const outside = document.createElement("input");
  document.body.append(outside);
  outside.focus();
  act(() => { content.append(document.createElement("span")); });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(document.activeElement).toBe(outside);
  unmount();
  input.blur();
  content.append(document.createElement("textarea"));
  expect(document.activeElement).toBe(outside);
});

// Review regression: content arrives at 2 s, after the user chose navigation at 1 s.
// The original 10 s observer treats the tab strip/tree as idle and steals focus.
it.each(["tab strip", "session tree"])("keeps the user's %s focus when a terminal input mounts after two seconds", async (navigation) => {
  vi.useFakeTimers();
  const content = panel();
  const nav = document.createElement("button");
  nav.className = navigation === "tab strip" ? "st-tab-main" : "st-row";
  if (navigation === "session tree") nav.setAttribute("role", "option");
  nav.setAttribute("data-studio-nav", "");
  document.body.append(nav);
  renderHook(() => useFocusActivePane("chat"));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  act(() => { fireEvent.keyDown(document, { key: "Tab" }); nav.focus(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); content.append(document.createElement("textarea")); });
  expect(document.activeElement).toBe(nav);
});

it.each(["keydown", "pointerdown"] as const)("ends pending autofocus on %s even when focus remains on body", async (type) => {
  const content = panel();
  renderHook(() => useFocusActivePane("chat"));
  act(() => { document.dispatchEvent(new Event(type, { bubbles: true })); content.append(document.createElement("textarea")); });
  await act(async () => { await Promise.resolve(); });
  expect(document.activeElement).toBe(document.body);
});

it("does not resume autofocus after another field took focus and blurred", async () => {
  const content = panel();
  const outside = document.createElement("input");
  document.body.append(outside);
  renderHook(() => useFocusActivePane("chat"));
  act(() => { outside.focus(); outside.blur(); content.append(document.createElement("textarea")); });
  await act(async () => { await Promise.resolve(); });
  expect(document.activeElement).toBe(document.body);
});

it("hands focus from renamed activating navigation to the pane, and supports a later explicit request", () => {
  const content = panel();
  const input = document.createElement("textarea");
  content.append(input);
  const nav = document.createElement("button");
  nav.className = "renamed-navigation";
  nav.setAttribute("data-studio-nav", "");
  document.body.append(nav);
  nav.focus();
  const { rerender } = renderHook(({ request }) => useFocusActivePane("chat", request), { initialProps: { request: 0 } });
  expect(document.activeElement).toBe(input);
  nav.focus();
  expect(document.activeElement).toBe(nav);
  rerender({ request: 1 });
  expect(document.activeElement).toBe(input);
});

it("does not cancel the new observer with the activation keystroke still propagating", async () => {
  const first = panel();
  const second = panel();
  second.setAttribute("aria-labelledby", "st-tab-next");
  second.hidden = true;
  const { rerender } = renderHook(({ id }) => useFocusActivePane(id), { initialProps: { id: "chat" } });
  const activate = () => {
    first.hidden = true;
    second.hidden = false;
    rerender({ id: "next" });
  };
  window.addEventListener("keydown", activate, { once: true });
  act(() => { fireEvent.keyDown(document, { key: "1", ctrlKey: true }); });
  const input = document.createElement("textarea");
  act(() => { second.append(input); });
  await waitFor(() => expect(document.activeElement).toBe(input));
});

it("keeps its own input focus through a StrictMode effect restart and subsequent reparent", async () => {
  const content = panel();
  const input = document.createElement("textarea");
  content.append(input);
  renderHook(() => useFocusActivePane("chat"), { wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode> });
  expect(document.activeElement).toBe(input);
  const stage = document.createElement("div");
  act(() => { content.append(stage); stage.append(input); input.blur(); });
  await waitFor(() => expect(document.activeElement).toBe(input));
});
