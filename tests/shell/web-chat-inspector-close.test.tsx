// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WebChatInspectorProps } from "../../shell/src/components/chat/useWebChatInspector";
import { WebChatInspector } from "../../shell/src/components/chat/WebChatInspector";

const terminalProps = vi.hoisted(() => vi.fn());
vi.mock("../../shell/src/components/terminal/TerminalPane", () => ({ TerminalPane: (props: unknown) => { terminalProps(props); return <div>Connected terminal</div>; } }));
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

// Hamed 2026-12-13: the Studio end card, inside the side panel whose terminal it ends.
it("asks before stopping an active terminal and keeps it running when canceled", async () => {
  const workspaceId = `tws_${"a".repeat(32)}`;
  const tabId = `tt_${"b".repeat(32)}`;
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Response("{}", { status: 200 });
    if (_url.endsWith("/api/terminal/workspaces")) return Response.json({ workspaces: [{ id: workspaceId, tabs: [{ id: tabId }] }] });
    return new Response(JSON.stringify({ entries: [] }), { status: 200 });
  });
  vi.stubGlobal("fetch", request);
  render(<WebChatInspector chatId="chat_one" gatewayUrl="http://localhost:4000" layoutKey={null} rootWidth={1200} railWidth={260}
    filePath={null} onFilePathChange={vi.fn()} terminalSessionIds={[`${workspaceId}:${tabId}`]}
    sideChatClient={{ getSideChat: vi.fn(), createSideChat: vi.fn(), askSideChat: vi.fn() }} onSendToMain={vi.fn()} onClose={vi.fn()}/>);
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
  expect(await screen.findByText("Connected terminal")).toBeTruthy();
  expect(terminalProps).toHaveBeenCalledWith(expect.objectContaining({ chatId: "chat_one" }));
  fireEvent.click(screen.getByRole("button", { name: "Close Terminal tab" }));
  expect(screen.getByRole("alertdialog", { name: "End Terminal?" }).closest("aside")).not.toBeNull();
  expect(request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Keep" }));
  expect(screen.getByText("Connected terminal")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close Terminal tab" }));
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    `http://localhost:4000/api/terminal/workspaces/${workspaceId}/tabs/${tabId}`,
    expect.objectContaining({ method: "DELETE" }),
  ));
  await waitFor(() => expect(screen.getByRole("tabpanel", { name: "Files" })).toBeTruthy());
  expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
  expect(screen.queryByText("Connected terminal")).toBeNull();
});
