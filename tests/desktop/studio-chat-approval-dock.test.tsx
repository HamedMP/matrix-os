// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

// Figma 4.2 Studio/Approval in the Electron Studio Chat: the waiting approval docks above the real composer with the
// "in <project> · <computer>" caption, offers Approve for this chat when the request allows it, and ⌘↵ approves.
const flags = vi.hoisted(() => ({ chat: true }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { ChatApprovalDock } = await import("../../packages/ui/src/chat/chat-approval-dock");
const { DesktopChatApprovalScope } = await import("../../desktop/src/renderer/src/features/chat/DesktopChatApprovalScope");
const { ConversationTranscript } = await import("../../desktop/src/renderer/src/components/conversation/transcript");
const { SharedChatComposer } = await import("../../desktop/src/renderer/src/features/chat/SharedChatComposer");
const { canonicalChatPresentation } = await import("../../desktop/src/renderer/src/features/chat/canonical-chat-presentation");
const { useBoard } = await import("../../desktop/src/renderer/src/stores/board");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useRuntimeComputers } = await import("../../desktop/src/renderer/src/stores/runtime-computers");

function detail(): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("approval_required");
  const run = snapshot.runs[0]!;
  return { ...snapshot, activities: [{ id: "evt_request", chatId: run.chatId, runId: run.id, occurredAt: run.updatedAt,
    type: "approval.requested", approvalId: "approval_cmd", title: "Run a command · “bun run test”", safeDescription: "bun run test",
    actionDigest: "a".repeat(64), risk: "high", allowedDecisions: ["approve", "approve_for_session", "decline", "cancel"] }] } as CanonicalChatDetailResponse;
}

function Chat({ performAction, onSubmit }: { performAction: (...args: unknown[]) => Promise<void>; onSubmit: () => void }) {
  const [value, setValue] = useState("Ship it");
  return (
    <DesktopChatApprovalScope projectId="proj_demo" driverKind="codex">
      <ConversationTranscript turns={canonicalChatPresentation(detail())} callbacks={{ copyText: vi.fn(), performAction }} />
      <div data-testid="composer-area">
        <ChatApprovalDock />
        <SharedChatComposer value={value} onChange={setValue} onSubmit={onSubmit} busy={false}
          catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()}
          instanceLocked={false} canSubmit />
      </div>
    </DesktopChatApprovalScope>
  );
}

const dockOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-chat-approval-dock]");

beforeEach(() => {
  flags.chat = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useBoard.setState({ projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }] as never });
  useConnection.setState({ runtimeSlot: "primary" } as never);
  useRuntimeComputers.setState({ computers: [{ runtimeSlot: "primary", label: "Main computer" }] as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Electron Studio Chat docked approval (Figma 4.2)", () => {
  // Fault: the card stayed inline, lost the run context, or offered no session grant the request allows.
  it("docks the waiting approval above the composer with the caption and Approve for this chat", async () => {
    const performAction = vi.fn(async () => undefined);
    const { container } = render(<Chat performAction={performAction} onSubmit={vi.fn()} />);
    const dock = dockOf(container)!;
    const card = within(dock).getByRole("group", { name: "Needs your approval" });
    expect(within(card).getByText("in Demo · Main computer")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Waiting for your approval below" })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Approve for this chat" }));
    await waitFor(() => expect(performAction).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "approval_cmd", decision: "approve_for_session" }), undefined));
  });

  // Fault (QA): the caption never arrived because the computer list was not loaded (or named the primary computer
  // differently), and the card named no agent. Figma 4.2 names the chat's harness over the bare command.
  it("names the chat's harness, shows the bare command, and captions the primary computer before the list loads", () => {
    useRuntimeComputers.setState({ computers: [], runtimeSlot: null } as never);
    const { container } = render(<Chat performAction={vi.fn(async () => undefined)} onSubmit={vi.fn()} />);
    const card = within(dockOf(container)!).getByRole("group", { name: "Needs your approval" });
    expect(within(card).getByText("codex wants to run a command")).toBeInTheDocument();
    expect(within(card).getByText("bun run test").tagName).toBe("CODE");
    expect(within(card).getByText("in Demo · Main computer")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeInTheDocument();
  });

  // Fault: the shortcut missed the Lexical composer, so ⌘↵ sent the draft instead of approving.
  it("approves once from the real composer with Ctrl+Enter, without sending the draft", async () => {
    const performAction = vi.fn(async () => undefined);
    const onSubmit = vi.fn();
    render(<Chat performAction={performAction} onSubmit={onSubmit} />);
    const editor = screen.getByRole("textbox", { name: "Message chat", hidden: true });
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(performAction).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "approval_cmd", decision: "approve" }), undefined));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the classic Chat's approval inline, without a dock or caption", () => {
    flags.chat = false;
    const { container } = render(<Chat performAction={vi.fn(async () => undefined)} onSubmit={vi.fn()} />);
    expect(dockOf(container)).toBeNull();
    expect(screen.queryByRole("button", { name: "Waiting for your approval below" })).toBeNull();
    expect(screen.getByRole("group", { name: "Needs your approval" })).toBeInTheDocument();
    expect(screen.queryByText(/in Demo/)).toBeNull();
  });
});
