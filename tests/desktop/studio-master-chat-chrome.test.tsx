// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMasterScope } from "@matrix-os/contracts";

// Figma 5.1 `3060:17209` on Electron Studio: a master chat tab's subheader says "Matrix", what it sees, and offers the
// Global | <computer> | <project> switch; picking a scope opens that scope's master chat as a conversation tab.
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
const { StudioSurfaceChrome } = await import("../../desktop/src/renderer/src/features/studio/StudioSurfaceChrome");
const { openStudioChatTab } = await import("../../desktop/src/renderer/src/features/studio/studio-actions");
const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
const { MasterChatsChromeProvider, useMasterChatsChrome } = await import("../../packages/ui/src/chat/MasterChatChrome");

function fakeClient() {
  const masters = new Map<ChatMasterScope, string>([["global", "chat_global"], ["project:proj_demo", "chat_demo"]]);
  const master = (scope: ChatMasterScope) => ({ scope, record: { chat: { id: masters.get(scope)!, title: "Master chat" } } });
  return {
    ensureMaster: vi.fn(async (scope: ChatMasterScope) => {
      if (!masters.has(scope)) masters.set(scope, `chat_${masters.size}`);
      return master(scope) as never;
    }),
    listMasters: vi.fn(async () => [...masters.keys()].map(master) as never),
  };
}

/** DesktopStudioRoot in miniature: the master chats it reads and one chat tab's chrome. */
function Studio({ client, chatId }: { client: ReturnType<typeof fakeClient>; chatId: string }) {
  const masters = useMasterChatsChrome({ client, enabled: true, computer: { id: "computer:primary", label: "Main computer" },
    projectLabel: (id) => (id === "proj_demo" ? "matrix-os" : undefined), openChat: openStudioChatTab });
  return (
    <MasterChatsChromeProvider value={masters.chrome}>
      <StudioSurfaceChrome fallbackTitle="New chat" context={["matrix-os", "Main computer"]} chatId={chatId}><div>chat body</div></StudioSurfaceChrome>
    </MasterChatsChromeProvider>
  );
}

const subheader = (container: HTMLElement) => container.querySelector<HTMLElement>(".st-surface-subheader")!;

beforeEach(() => { useTabs.setState({ tabs: [], activeTabId: null }); });
afterEach(() => { cleanup(); });

describe("Electron Studio master chat chrome (Figma 5.1)", () => {
  // Fault (WS-3 handoff): the pinned master chat showed the tab's project · computer, not what it sees, and no switch.
  it("titles the master chat Matrix with Global | computer | project, and opens the picked scope's chat", async () => {
    const view = render(<Studio client={fakeClient()} chatId="chat_global" />);
    const header = subheader(view.container);
    await waitFor(() => expect(within(header).getByText("Matrix")).toBeInTheDocument());
    expect(within(header).getByText("Master chat · sees every computer and project")).toBeInTheDocument();
    const scopes = within(header).getByRole("radiogroup", { name: "Master chat scope" });
    expect(within(scopes).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Global", "Main computer", "matrix-os"]);
    fireEvent.click(within(scopes).getByRole("radio", { name: "matrix-os" }));
    await waitFor(() => expect(useTabs.getState().tabs).toEqual([expect.objectContaining({ kind: "work", chatId: "chat_demo" })]));
  });

  it("names a project master by its project and keeps an ordinary chat's context", async () => {
    const client = fakeClient();
    const view = render(<Studio client={client} chatId="chat_demo" />);
    await waitFor(() => expect(within(subheader(view.container)).getByText("Master chat · sees project matrix-os")).toBeInTheDocument());
    view.rerender(<Studio client={client} chatId="chat_plain" />);
    expect(within(subheader(view.container)).getByText("matrix-os · Main computer")).toBeInTheDocument();
    expect(within(subheader(view.container)).queryByRole("radiogroup")).toBeNull();
  });
});
