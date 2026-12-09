// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, MatrixClientError, type ClientTransport } from "@matrix-os/client";
import { XpClassicView, xpClassicSourcesFor } from "../../packages/ui/src/views/xp-classic";

afterEach(cleanup);
const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

/** A gateway stand-in: the SDK still checks every reply against the real operation schemas. */
function fakeGateway(initial: { revision: number; document: unknown } = { revision: 0, document: {} }) {
  let slot = { ...initial };
  const patches: unknown[] = [];
  let conflictOnce = false;
  const transport: ClientTransport = {
    call: async (operation, input) => {
      const body = input as Record<string, unknown>;
      if (operation === "terminal.tabs.list") {
        return { workspaces: [{ id: WS, scope: "main", status: "running", tabs: [{ ref: { workspaceId: WS, tabId: TAB }, name: "zsh", status: "running" }] }] };
      }
      if (operation === "views.state.get") return { view: body.view, revision: slot.revision, document: slot.document, updatedAt: null };
      if (operation === "views.state.patch") {
        if (conflictOnce) { conflictOnce = false; slot = { revision: slot.revision + 1, document: { other: true } }; throw new MatrixClientError("conflict"); }
        if (body.baseRevision !== slot.revision) throw new MatrixClientError("conflict");
        patches.push(body.document);
        slot = { revision: slot.revision + 1, document: body.document };
        return { view: body.view, revision: slot.revision };
      }
      throw new MatrixClientError("unavailable");
    },
  };
  const client = createMatrixClient({ platformUrl: "", auth: { kind: "session" }, gatewayTransport: transport } as never);
  /** Another device's save. */
  const remote = (document: unknown) => { slot = { revision: slot.revision + 1, document }; };
  return { client, patches, slot: () => slot, remote, conflictNext: () => { conflictOnce = true; } };
}

function renderView(gateway: ReturnType<typeof fakeGateway>) {
  const sources = xpClassicSourcesFor(gateway.client);
  const renderItem = vi.fn((ref: { kind: string; id: string }) => <div data-testid={`content-${ref.kind}-${ref.id}`}>{ref.kind} {ref.id}</div>);
  render(<XpClassicView loadTerminals={sources.loadTerminals} layoutStore={sources.layoutStore} chats={[{ id: "chat_1", title: "Plan the launch" }]} renderItem={renderItem} />);
  return renderItem;
}

describe("XP Classic view (B3, E6)", () => {
  it("opens a terminal from the desktop and restores a maximized window", async () => {
    renderView(fakeGateway());
    fireEvent.click(screen.getByRole("button", { name: "Terminals" }));
    fireEvent.click(await screen.findByRole("button", { name: "zsh" }));
    const content = screen.getByTestId(`content-terminal-${TAB}`);
    fireEvent.click(screen.getByRole("button", { name: "Maximize zsh" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore zsh" }));
    expect(screen.getByTestId(`content-terminal-${TAB}`)).toBe(content);
  });

  it("focuses shortcut choices, restores focus on Escape, and dismisses on outside interaction", async () => {
    renderView(fakeGateway());
    const trigger = screen.getByRole("button", { name: "Chats" });
    fireEvent.click(trigger);
    const choice = await screen.findByRole("button", { name: "Plan the launch" });
    await waitFor(() => expect(document.activeElement).toBe(choice));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(choice, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "Chats" });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.pointerDown(screen.getByRole("toolbar"));
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  });

  // Fault: XP Classic shows its own copies instead of the same chats and terminals as Studio.
  it("opens the same chat and terminal ids as Studio, through the host's own surfaces", async () => {
    const gateway = fakeGateway();
    renderView(gateway);
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "zsh" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "zsh" }));
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
    expect(screen.getByTestId(`content-terminal-${TAB}`)).toBeTruthy();
    expect(screen.getByTestId("content-chat-chat_1")).toBeTruthy();
    expect(screen.getByRole("region", { name: "zsh" })).toBeTruthy();
    expect(screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent)).toEqual(["Plan the launch"]);
  });

  it("saves the layout to its own views.state slot and restores it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const gateway = fakeGateway();
      renderView(gateway);
      fireEvent.click(screen.getByRole("button", { name: "start" }));
      await waitFor(() => screen.getByRole("button", { name: "Plan the launch" }));
      fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
      fireEvent.click(screen.getByRole("button", { name: "Maximize Plan the launch" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      await waitFor(() => expect(gateway.patches).toHaveLength(1));
      cleanup();
      renderView(gateway);
      await waitFor(() => expect(screen.getByRole("button", { name: "Restore Plan the launch" })).toBeTruthy());
    } finally {
      vi.useRealTimers();
    }
  });

  // Fault: a save that conflicts with another device silently drops the local change.
  it("keeps a local change through a save conflict", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const gateway = fakeGateway();
      renderView(gateway);
      fireEvent.click(screen.getByRole("button", { name: "start" }));
      await waitFor(() => screen.getByRole("button", { name: "Plan the launch" }));
      gateway.conflictNext();
      fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      await waitFor(() => expect(gateway.patches).toHaveLength(1));
      expect(JSON.stringify(gateway.slot().document)).toContain("chat_1");
      expect(screen.getByRole("region", { name: "Plan the launch" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // Codex re-review P0: when both devices changed the windows, the hook re-read the revision and saved
  // the whole local layout over the other device's, with no choice for the user.
  describe("when another device changed the same windows", () => {
    const otherDevice = { version: 1, windows: [{ key: `terminal:${TAB}`, ref: { kind: "terminal", id: TAB, workspaceId: WS }, x: 10, y: 10, w: 700, h: 400, minimized: false }], opened: [`terminal:${TAB}`], focused: `terminal:${TAB}` };

    async function conflictAfterLocalMove(gateway: ReturnType<typeof fakeGateway>) {
      renderView(gateway);
      fireEvent.click(screen.getByRole("button", { name: "start" }));
      await waitFor(() => screen.getByRole("button", { name: "Plan the launch" }));
      fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      await waitFor(() => expect(gateway.patches).toHaveLength(1));
      gateway.remote(otherDevice);
      fireEvent.click(screen.getByRole("button", { name: "Minimize Plan the launch" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      await waitFor(() => expect(screen.getByRole("status", { name: "Layout changed on another device" })).toBeTruthy());
    }

    it("keeps their layout saved until the user chooses, then 'Use theirs' shows it", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const gateway = fakeGateway();
        await conflictAfterLocalMove(gateway);
        expect(gateway.slot().document).toEqual(otherDevice);
        fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
        await waitFor(() => expect(screen.getByRole("region", { name: "zsh" })).toBeTruthy());
        expect(screen.queryByRole("status", { name: "Layout changed on another device" })).toBeNull();
        expect(gateway.slot().document).toEqual(otherDevice);
      } finally {
        vi.useRealTimers();
      }
    });

    it("'Keep mine' saves this device's layout", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const gateway = fakeGateway();
        await conflictAfterLocalMove(gateway);
        fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
        await waitFor(() => expect(JSON.stringify(gateway.slot().document)).toContain("chat_1"));
        expect(JSON.stringify(gateway.slot().document)).not.toContain(TAB);
        expect(screen.queryByRole("status", { name: "Layout changed on another device" })).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("minimizes from the title bar and restores from the taskbar", async () => {
    const gateway = fakeGateway();
    renderView(gateway);
    fireEvent.click(screen.getByRole("button", { name: "start" }));
    await waitFor(() => screen.getByRole("button", { name: "Plan the launch" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
    fireEvent.click(screen.getByRole("button", { name: "Minimize Plan the launch" }));
    expect(screen.queryByRole("region", { name: "Plan the launch" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
    expect(screen.getByRole("region", { name: "Plan the launch" })).toBeTruthy();
  });
});
