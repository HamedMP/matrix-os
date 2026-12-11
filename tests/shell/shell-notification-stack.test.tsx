// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ActivityInboxItemSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentToastCard } from "@matrix-os/ui/agents";
import {
  ShellNotificationStack,
} from "../../shell/src/components/ShellNotificationStack.js";
import { ShellNotificationCard } from "../../shell/src/components/ShellNotificationCard.js";
import { ShellNotificationPortal } from "../../shell/src/components/ShellNotificationPortal.js";
import { Toaster } from "../../shell/src/components/ui/sonner.js";
import { SHELL_Z_INDEX } from "../../shell/src/lib/shell-layering.js";
import {
  getShellNotificationHostSnapshot,
  subscribeShellNotificationHost,
} from "../../shell/src/components/shell-notification-host.js";

describe("ShellNotificationStack", () => {
  it("puts agent and generic notifications in the same live host and keeps both actions usable", async () => {
    const open = vi.fn();
    const undo = vi.fn();
    const item = ActivityInboxItemSchema.parse({
      id: "00000000-0000-4000-8000-000000000001", computerId: "main", source: "watchdog", sourceRef: "qa-fixture",
      kind: "stalled", state: "open", revision: 1, title: "Build review", preview: "Waiting for confirmation", harness: null,
      target: { kind: "terminal", workspaceId: "w", tabId: "t" }, actions: [], suggestedReplies: [],
      readAt: null, readDevice: null, snoozedUntil: null, seq: 1,
      createdAt: "2026-12-10T18:00:00Z", updatedAt: "2026-12-10T18:00:00Z",
    });
    document.documentElement.setAttribute("data-studio-active", "");
    const view = render(<>
      <Toaster />
      <ShellNotificationPortal>
        <AgentToastCard row={{ item, computerId: "main", computerName: "Main computer" }} needsYou={1}
          onOpen={open} onOpenInbox={vi.fn()} onDismiss={vi.fn()} />
      </ShellNotificationPortal>
    </>);
    try {
      act(() => { toast.success("Folder renamed", { duration: Infinity, action: { label: "Undo", onClick: undo } }); });
      const notice = await screen.findByText("Folder renamed");
      const stack = screen.getByTestId("shell-notification-stack");
      expect(stack).toContainElement(notice);
      expect(stack).toContainElement(screen.getByTestId("agent-toast"));
      fireEvent.click(within(stack).getByRole("button", { name: "Review" }));
      fireEvent.click(within(stack).getByRole("button", { name: "Undo" }));
      expect(open).toHaveBeenCalledOnce();
      expect(undo).toHaveBeenCalledOnce();
    } finally {
      act(() => { toast.dismiss(); });
      view.unmount();
      document.documentElement.removeAttribute("data-studio-active");
    }
  });

  it("anchors shell overlays in a shared top-right viewport stack", () => {
    render(
      <ShellNotificationStack>
        <ShellNotificationCard data-testid="shell-notification-card">
          <button type="button">Retry</button>
        </ShellNotificationCard>
      </ShellNotificationStack>,
    );

    const stack = screen.getByTestId("shell-notification-stack");
    expect(stack.className).toContain("fixed");
    expect(stack.className).toContain("right-3");
    expect(stack.className).toContain("top-[calc(env(safe-area-inset-top)+0.75rem)]");
    expect(stack.className).toContain("md:top-9");
    expect(stack.className).toContain("pointer-events-none");
    expect(stack.className).toContain("flex-col");
    expect(stack.style.zIndex).toBe(String(SHELL_Z_INDEX.notifications));

    const card = screen.getByTestId("shell-notification-card");
    expect(card.className).toContain("pointer-events-auto");
    expect(card.className).toContain("max-w-[min(92vw,560px)]");
  });

  it("does not assign duplicate card test ids by default", () => {
    render(
      <ShellNotificationStack>
        <ShellNotificationCard>First</ShellNotificationCard>
        <ShellNotificationCard>Second</ShellNotificationCard>
      </ShellNotificationStack>,
    );

    expect(screen.queryByTestId("shell-notification-card")).toBeNull();
  });

  it("only assigns the host id to registering stacks", () => {
    render(
      <ShellNotificationStack registerHost={false}>
        <ShellNotificationCard>Fallback</ShellNotificationCard>
      </ShellNotificationStack>,
    );

    const stack = screen.getByTestId("shell-notification-stack");
    expect(stack.id).toBe("");
  });

  it("keeps the registered host stable across rerenders", () => {
    const hostChanges: Array<HTMLElement | null> = [];
    const unsubscribe = subscribeShellNotificationHost(() => {
      hostChanges.push(getShellNotificationHostSnapshot());
    });

    const { rerender, unmount } = render(
      <ShellNotificationStack>
        <ShellNotificationCard>First</ShellNotificationCard>
      </ShellNotificationStack>,
    );

    expect(hostChanges).toHaveLength(1);
    const host = hostChanges[0];
    expect(host).toBeInstanceOf(HTMLElement);

    rerender(
      <ShellNotificationStack>
        <ShellNotificationCard>Second</ShellNotificationCard>
      </ShellNotificationStack>,
    );

    expect(hostChanges).toEqual([host]);

    unmount();
    unsubscribe();
  });
});
