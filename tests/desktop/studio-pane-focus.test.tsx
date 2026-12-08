// @vitest-environment jsdom
// Outcome: tab activation focuses asynchronous content and keeps focus through a terminal DOM move.
// Faults: the old 60-frame retry stops before content arrives; reparenting a focused textarea blurs it.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFocusActivePane } from "@desktop/renderer/src/features/studio/desktop-studio-hooks";

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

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
