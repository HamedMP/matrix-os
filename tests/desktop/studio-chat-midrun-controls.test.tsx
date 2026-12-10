// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { mockSharedComposerPopoverLayout, setSharedComposerText } from "./shared-chat-composer-test-utils";

// Figma 5.12 `3067:21821` (Mid-run controls) on Electron Desktop's Studio Chat, at parity with Web: while a run is
// active the shared Steer/Queue switch sits under the composer. ↵ queues; ⌘↵ (Ctrl+↵ off macOS, as in jsdom) steers
// only a run that takes same-run steering. A waiting tool approval keeps ⌘↵ first; with no run ⌘↵ sends as before.
const flags = vi.hoisted(() => ({ chat: true }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { ChatApprovalDock } = await import("../../packages/ui/src/chat/chat-approval-dock");
const { DesktopChatApprovalScope } = await import("../../desktop/src/renderer/src/features/chat/DesktopChatApprovalScope");
const { ConversationTranscript } = await import("../../desktop/src/renderer/src/components/conversation/transcript");
const { SharedChatComposer } = await import("../../desktop/src/renderer/src/features/chat/SharedChatComposer");
const { CanonicalChatWorkspace } = await import("../../desktop/src/renderer/src/features/chat/CanonicalChatWorkspace");
const { canonicalChatPresentation } = await import("../../desktop/src/renderer/src/features/chat/canonical-chat-presentation");
const { useBoard } = await import("../../desktop/src/renderer/src/stores/board");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useRuntimeComputers } = await import("../../desktop/src/renderer/src/stores/runtime-computers");
const { createCanonicalChatWorkspaceClient, providerCatalog } = await import("./canonical-chat-workspace-test-utils");

type Submission = import("../../desktop/src/renderer/src/features/chat/SharedChatComposer").SharedChatComposerSubmission;

function approvalDetail(): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("approval_required");
  const run = snapshot.runs[0]!;
  return { ...snapshot, activities: [{ id: "evt_request", chatId: run.chatId, runId: run.id, occurredAt: run.updatedAt,
    type: "approval.requested", approvalId: "approval_cmd", title: "Run a command · “bun run test”", safeDescription: "bun run test",
    actionDigest: "a".repeat(64), risk: "high", allowedDecisions: ["approve", "decline", "cancel"] }] } as CanonicalChatDetailResponse;
}

/** The real Electron composer as the workspace mounts it; `midRun` is set only while a run is active. */
function Composer({ onSubmit, midRun, approval = false, performAction = vi.fn(async () => undefined), initial = "Use an injectable timer instead", onAbort = vi.fn() }: {
  onSubmit: (submission: Submission) => void; midRun?: { steerAvailable: boolean }; approval?: boolean;
  performAction?: (...args: unknown[]) => Promise<void>; initial?: string; onAbort?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <DesktopChatApprovalScope projectId="proj_demo" driverKind="codex">
      {approval ? <ConversationTranscript turns={canonicalChatPresentation(approvalDetail())} callbacks={{ copyText: vi.fn(), performAction }} /> : null}
      <ChatApprovalDock />
      <SharedChatComposer value={value} onChange={setValue} onSubmit={onSubmit} busy={Boolean(midRun)} submitWhileBusy={Boolean(midRun)}
        onAbort={midRun ? onAbort : undefined} midRun={midRun}
        catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()} instanceLocked={false} canSubmit />
    </DesktopChatApprovalScope>
  );
}

const editor = () => screen.getByRole("textbox", { name: "Message chat", hidden: true });
const ctrlEnter = () => fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

let restoreLayout: () => void = () => {};
beforeEach(() => {
  flags.chat = true;
  restoreLayout = mockSharedComposerPopoverLayout();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useBoard.setState({ projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }] as never });
  useConnection.setState({ runtimeSlot: "primary" } as never);
  useRuntimeComputers.setState({ computers: [{ runtimeSlot: "primary", label: "Main computer" }] as never });
});
afterEach(() => { cleanup(); restoreLayout(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Electron Studio composer Steer/Queue switch (Figma 5.12)", () => {
  // Fault: Electron had no switch, or kept it after the run ended, or the placeholder did not say it queues.
  it("shows the switch and the queue placeholder only while a run is active", () => {
    const view = render(<Composer onSubmit={vi.fn()} midRun={{ steerAvailable: true }} initial="" />);
    const group = screen.getByRole("radiogroup", { name: "When to send a follow-up" });
    expect(within(group).getByRole("radio", { name: "Queue" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: "Steer now" })).toBeEnabled();
    expect(document.querySelector('[data-slot="shared-chat-composer"] [aria-label="When to send a follow-up"]')).not.toBeNull();
    expect(screen.getByText("Queue a follow-up…")).toBeInTheDocument();
    view.rerender(<Composer onSubmit={vi.fn()} initial="" />);
    expect(screen.queryByRole("radiogroup", { name: "When to send a follow-up" })).toBeNull();
  });

  // Fault: Ctrl+Enter queued like Enter instead of steering a run that takes same-run steering.
  it("queues on Enter and steers on Ctrl+Enter when the run takes same-run steering", async () => {
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} midRun={{ steerAvailable: true }} />);
    fireEvent.keyDown(editor(), { key: "Enter" });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty("steerActiveRun");
    ctrlEnter();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ text: "Use an injectable timer instead", steerActiveRun: true });
  });

  it("makes Enter steer once Steer now is picked", async () => {
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} midRun={{ steerAvailable: true }} />);
    fireEvent.click(screen.getByRole("radio", { name: "Steer now" }));
    fireEvent.keyDown(editor(), { key: "Enter" });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ steerActiveRun: true });
  });

  // Fault (Figma 5.12): the round action turned into a text Send during a run instead of Stop.
  it("keeps the round Stop action during a run, even with a draft, and Stop stops the run", () => {
    const onAbort = vi.fn();
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} midRun={{ steerAvailable: true }} onAbort={onAbort} />);
    const toolbar = document.querySelector<HTMLElement>('[data-slot="prompt-input-toolbar"]')!;
    expect(within(toolbar).queryByRole("button", { name: "Send" })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: "Queue next" })).toBeNull();
    // Figma 5.12: a solid dark round button with the square stop glyph, not the pink ring.
    const stop = within(toolbar).getByRole("button", { name: "Stop", exact: true });
    expect(stop).toHaveAttribute("data-stop-glyph", "square");
    expect(stop.style.background).toContain("--studio-action-primary");
    expect(stop.style.background).not.toMatch(/danger|destructive/);
    fireEvent.click(stop);
    expect(onAbort).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: the hint row under the composer drifted from Figma 5.12's single line.
  it("shows the one Figma hint row under the composer while a run is active", () => {
    render(<Composer onSubmit={vi.fn()} midRun={{ steerAvailable: true }} />);
    const row = screen.getByRole("radiogroup", { name: "When to send a follow-up" }).parentElement!;
    // jsdom is not macOS: the shared shortcut helper shows the Ctrl forms.
    expect(row.textContent).toBe("Steer now Ctrl+Enter | Queue Enter · Steer: next tool step · Queue: after turn.");
  });

  // Fault: a run that can't take steering still let Ctrl+Enter send, or hid why Steer is off.
  it("disables Steer now with its reason and sends nothing on Ctrl+Enter when the run can't steer", async () => {
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} midRun={{ steerAvailable: false }} />);
    expect(screen.getByRole("radio", { name: "Steer now" })).toBeDisabled();
    expect(screen.getByText("This run can't be steered. Queue: after turn.")).toBeInTheDocument();
    ctrlEnter();
    await settle();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(editor().textContent).toBe("Use an injectable timer instead");
  });

  // Fault: steering took Ctrl+Enter from a waiting tool approval (4.2 dock), so the run stayed blocked.
  it("lets a waiting approval take Ctrl+Enter before steering", async () => {
    const onSubmit = vi.fn();
    const performAction = vi.fn(async () => undefined);
    render(<Composer onSubmit={onSubmit} midRun={{ steerAvailable: true }} approval performAction={performAction} />);
    ctrlEnter();
    await waitFor(() => expect(performAction).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "approval_cmd", decision: "approve" }), undefined));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Fault: the steer key handling changed Ctrl+Enter for a composer with no active run.
  it("keeps Ctrl+Enter's existing send with no active run", async () => {
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} />);
    ctrlEnter();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty("steerActiveRun");
  });
});

describe("Electron Studio Chat workspace steers through the existing queue (Figma 5.12)", () => {
  function runningWorkspace(steering: "same_run" | undefined) {
    const running = createCanonicalChatFixture("running").snapshot;
    const run = { ...running.runs[0]!, capabilitySnapshot: { ...running.runs[0]!.capabilitySnapshot, ...(steering ? { steering } : {}) } };
    const { project: _project, providerBinding, activeRun, ...chat } = running.chat;
    const record = { chat, projectId: "matrix-os", providerBinding, activeRun };
    const queued = {
      id: "qturn_steer_1", chatId: chat.id, clientRequestId: "req_steer_1", position: 1, parts: [{ type: "text" as const, text: "Use an injectable timer" }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" }, createdAt: chat.createdAt, updatedAt: chat.updatedAt,
    };
    const client = createCanonicalChatWorkspaceClient();
    vi.mocked(client.list).mockResolvedValue({ items: [record] });
    vi.mocked(client.getDetail).mockResolvedValue({ record, messages: running.messages, turns: running.turns, runs: [run], activities: [], queuedTurns: [] });
    vi.mocked(client.queueTurn).mockResolvedValue({ queuedTurn: queued, queueDepth: 1 });
    vi.mocked(client.steerQueuedTurn).mockResolvedValue({ runId: run.id, turnId: run.turnId, steering: "accepted", message: {
      id: "msg_steered", chatId: chat.id, seq: 2, role: "user", state: "committed", turnId: run.turnId, runId: run.id,
      parts: queued.parts, createdAt: chat.updatedAt } });
    useConnection.setState({ status: "signed-in", userId: chat.ownerScope.ownerId } as never);
    window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as never;
    render(<CanonicalChatWorkspace client={client} projectId="matrix-os" projectLabel="Matrix OS" initialChatId={chat.id}
      initialView="conversation" active catalog={providerCatalog} />);
    return { client, chatId: chat.id, run };
  }

  // Fault: the workspace dropped the steer request, or sent a direct turn instead of queue-then-steer.
  it("queues the draft and moves it into the active run on Ctrl+Enter", async () => {
    const { client, chatId, run } = runningWorkspace("same_run");
    const reply = await screen.findByRole("textbox", { name: "Reply to chat" });
    await screen.findByRole("radiogroup", { name: "When to send a follow-up" });
    await setSharedComposerText(reply, "Use an injectable timer");
    fireEvent.keyDown(reply, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(client.steerQueuedTurn).toHaveBeenCalledWith(chatId, run.id, "qturn_steer_1",
      expect.objectContaining({ expectedTurnId: run.turnId })));
    expect(client.queueTurn).toHaveBeenCalledOnce();
    expect(client.admitTurn).not.toHaveBeenCalled();
  });

  it("sends nothing on Ctrl+Enter when the active run can't take steering", async () => {
    const { client } = runningWorkspace(undefined);
    const reply = await screen.findByRole("textbox", { name: "Reply to chat" });
    expect(await screen.findByRole("radio", { name: "Steer now" })).toBeDisabled();
    await setSharedComposerText(reply, "Steer this please");
    fireEvent.keyDown(reply, { key: "Enter", ctrlKey: true });
    await settle();
    expect(client.queueTurn).not.toHaveBeenCalled();
    expect(client.steerQueuedTurn).not.toHaveBeenCalled();
    expect(reply.textContent).toBe("Steer this please");
  });
});
