// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, MatrixClientError, type ClientTransport } from "@matrix-os/client";
import { WIN11_VIEW_ID } from "@matrix-os/contracts/view-registry";
import { Win11View, win11SourcesFor } from "../../packages/ui/src/views/win11";

afterEach(cleanup);
const WS = `tws_${"c".repeat(32)}`;
const TAB = `tt_${"d".repeat(32)}`;

describe("Win11 view (B4, V10)", () => {
  // Fault: Win11 shows its own items or writes into another view's state slot.
  it("opens the same chat and terminal ids as Studio and keeps its layout in its own slot", async () => {
    const slots: string[] = [];
    const transport: ClientTransport = {
      call: async (operation, input) => {
        const body = input as Record<string, unknown>;
        if (operation === "terminal.tabs.list") {
          return { workspaces: [{ id: WS, scope: "main", status: "running", tabs: [{ ref: { workspaceId: WS, tabId: TAB }, name: "build", status: "running" }] }] };
        }
        if (operation === "views.state.get") { slots.push(String(body.view)); return { view: body.view, revision: 0, document: {}, updatedAt: null }; }
        throw new MatrixClientError("unavailable");
      },
    };
    const client = createMatrixClient({ platformUrl: "", auth: { kind: "session" }, gatewayTransport: transport } as never);
    const sources = win11SourcesFor(client);
    render(<Win11View loadTerminals={sources.loadTerminals} layoutStore={sources.layoutStore} chats={[{ id: "chat_9", title: "Release notes" }]}
      renderItem={vi.fn((ref) => <div data-testid={`content-${ref.kind}-${ref.id}`} />)} />);
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    await waitFor(() => screen.getByRole("button", { name: "build" }));
    fireEvent.click(screen.getByRole("button", { name: "build" }));
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    fireEvent.click(screen.getByRole("button", { name: "Release notes" }));
    expect(screen.getByTestId(`content-terminal-${TAB}`)).toBeTruthy();
    expect(screen.getByTestId("content-chat-chat_9")).toBeTruthy();
    expect(screen.getByRole("region", { name: "build" })).toBeTruthy();
    expect(slots).toEqual([WIN11_VIEW_ID]);
    fireEvent.click(screen.getByRole("button", { name: "Minimize build" }));
    expect(screen.queryByRole("region", { name: "build" })).toBeNull();
  });
});
