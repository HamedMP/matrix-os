// @vitest-environment jsdom
import React, { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestChatSearchShortcut, useChatSearchShortcut } from "../../packages/ui/src/chat-search-shortcut.js";

afterEach(cleanup);

function Desktop({ onSearch }: { onSearch(): void }) {
  const chatRoot = useRef<HTMLDivElement>(null);
  // The Chat window stays "active" (focused in the window manager) after a click on the wallpaper.
  useChatSearchShortcut(true, onSearch, chatRoot);
  return (
    <>
      <div data-testid="wallpaper" />
      <div ref={chatRoot} data-testid="chat-window"><p>Transcript</p><input aria-label="Composer" /></div>
    </>
  );
}

// Fault (integrator bug ws5-chat-window-grabs-global-ctrl-k): an open Chat window claimed Ctrl+K after the owner had
// clicked the wallpaper, so the global palette could not be opened from the keyboard.
it("leaves Ctrl+K to the global palette after a click outside the Chat window", () => {
  const onSearch = vi.fn();
  render(<Desktop onSearch={onSearch} />);
  fireEvent.pointerDown(screen.getByTestId("wallpaper"));
  expect(requestChatSearchShortcut()).toBe(false);
  expect(onSearch).not.toHaveBeenCalled();
});

it("claims Ctrl+K after a click or keyboard focus inside the Chat window", () => {
  const onSearch = vi.fn();
  render(<Desktop onSearch={onSearch} />);
  fireEvent.pointerDown(screen.getByText("Transcript"));
  expect(requestChatSearchShortcut()).toBe(true);
  fireEvent.pointerDown(screen.getByTestId("wallpaper"));
  screen.getByLabelText("Composer").focus();
  expect(requestChatSearchShortcut()).toBe(true);
  expect(onSearch).toHaveBeenCalledTimes(2);
});
