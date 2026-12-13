// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WebChatInspectorProps } from "../../shell/src/components/chat/useWebChatInspector";
import { WebChatInspector } from "../../shell/src/components/chat/WebChatInspector";

vi.mock("../../shell/src/components/terminal/TerminalPane", () => ({ TerminalPane: () => <div>Connected terminal</div> }));
vi.mock("../../shell/src/hooks/useTheme", () => ({ useTheme: () => ({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

function inspectorProps(overrides: Partial<WebChatInspectorProps> = {}): WebChatInspectorProps {
  return {
    chatId: "chat_close", gatewayUrl: "http://localhost:4000", layoutKey: null, rootWidth: 1512, railWidth: 240, filePath: null,
    onFilePathChange: vi.fn(), terminalSessionIds: [],
    sideChatClient: { getSideChat: vi.fn(async () => ({ threadId: null, messages: [] })), createSideChat: vi.fn(), askSideChat: vi.fn() },
    onSendToMain: vi.fn(), onClose: vi.fn(), ...overrides,
  } as WebChatInspectorProps;
}

// UX polish (Hamed 2026-12-13): × on the panel's last tab hides the panel instead of leaving an
// empty New tab behind; × on any other tab keeps the panel open. Fault caught: the last close
// resetting to a lone New tab that can't be dismissed.
it("hides the inspector when its last tab is closed, and keeps it open while other tabs remain", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ entries: [] })));
  const onClose = vi.fn();
  render(<WebChatInspector {...inspectorProps({ onClose })}/>);
  fireEvent.click(screen.getByRole("button", { name: "Add inspector tab" }));
  fireEvent.click(screen.getByRole("button", { name: /Side chat/ }));
  fireEvent.click(screen.getByRole("button", { name: "Close Side chat tab" }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close Files tab" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("hides the inspector when the New tab picker is its last tab", () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ entries: [] })));
  const onClose = vi.fn();
  render(<WebChatInspector {...inspectorProps({ onClose })}/>);
  fireEvent.click(screen.getByRole("button", { name: "Add inspector tab" }));
  expect(screen.getByRole("tabpanel", { name: "New tab" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  fireEvent.click(screen.getByRole("button", { name: "Close Files tab" }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close New tab tab" }));
  expect(onClose).toHaveBeenCalledOnce();
});
