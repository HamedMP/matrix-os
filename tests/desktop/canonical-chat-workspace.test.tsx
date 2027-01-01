// @vitest-environment jsdom

import React, { useLayoutEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { CanonicalChatWorkspace } from "@desktop/renderer/src/features/chat/CanonicalChatWorkspace";
import { useRetainedComposerDrafts } from "@desktop/renderer/src/features/chat/retained-composer-drafts";
import type {
  CanonicalChatEventSource,
  CanonicalChatInvalidation,
} from "@desktop/renderer/src/lib/canonical-chat-client";
import { useBoard } from "@desktop/renderer/src/stores/board";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useCodingAgentWorkspace } from "@desktop/renderer/src/stores/coding-agent-workspace";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import {
  canonicalChatRecord as record,
  createCanonicalChatWorkspaceClient as client,
  providerCatalog,
  snapshot,
} from "./canonical-chat-workspace-test-utils";
import { mockSharedComposerPopoverLayout, setSharedComposerText } from "./shared-chat-composer-test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const resizeObserverCallbacks: ResizeObserverCallback[] = [];

class WorkspaceResizeObserver implements ResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resizeObserverCallbacks.push(callback);
  }

  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

function resizeChatWorkspace(width: number) {
  const workspace = document.querySelector<HTMLElement>('[data-slot="canonical-chat-workspace"]');
  if (!workspace) throw new Error("Canonical Chat workspace did not render");
  const entry = {
    target: workspace,
    contentRect: { width },
  } as unknown as ResizeObserverEntry;
  for (const callback of resizeObserverCallbacks) {
    callback([entry], {} as ResizeObserver);
  }
}

describe("CanonicalChatWorkspace", () => {
  let restoreComposerLayout: () => void;
  beforeAll(() => {
    globalThis.ResizeObserver = WorkspaceResizeObserver;
  });

  beforeEach(() => {
    restoreComposerLayout = mockSharedComposerPopoverLayout();
    resizeObserverCallbacks.length = 0;
    useBoard.setState(useBoard.getInitialState(), true);
    useConnection.setState(useConnection.getInitialState(), true);
    useRetainedComposerDrafts.setState(useRetainedComposerDrafts.getInitialState(), true);
    window.operator = {
      invoke: vi.fn(async () => ({ ok: true })),
      on: vi.fn(() => () => undefined),
    };
  });

  afterEach(() => {
    cleanup();
    restoreComposerLayout();
  });

  it.each([
    ["global", null, undefined],
    ["project", "matrix-os", "Matrix OS"],
  ] as const)("renders the same controller and shared surface for %s", async (_name, projectId, projectLabel) => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={projectId}
        projectLabel={projectLabel}
        active
        catalog={providerCatalog}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: snapshot.chat.title })).toBeTruthy());
    if (projectId === null) fireEvent.click(screen.getByRole("button", { name: snapshot.chat.title }));
    const surface = await screen.findByRole("region", { name: projectId ? "Project Chat" : "Global Chat" });
    expect(surface.getAttribute("data-chat-context")).toBe(projectId ? "project" : "global");
    expect(surface.querySelector('[data-slot="shared-chat-composer"]')).toBeTruthy();
  });

  it("retains transcript width and caps the canonical composer at the approved Figma card width", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const transcript = await screen.findByRole("log");
    const composer = screen.getByRole("textbox", { name: "Reply to chat" })
      .closest('[data-slot="shared-chat-composer"]');
    expect(composer?.parentElement).toBeTruthy();
    expect(transcript.className).toContain("max-w-[868px]");
    // The 808px wrapper minus 24px padding on each side yields the 760px card.
    expect(composer?.parentElement?.className).toContain("max-w-[808px]");
    expect(composer?.parentElement?.className).toContain("px-6");
  });

  it("renders Global Chat history beside the new-chat pane before a Chat is selected", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    expect(await screen.findByRole("complementary", { name: "Global chats" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Global Chat" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What should we build today?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Explore and understand code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Build a new feature, app, or tool" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review code and suggest changes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fix issues and failures" })).toBeTruthy();
    expect(screen.getByRole("button", { name: snapshot.chat.title })).toBeTruthy();
  });

  it.each(["foreground", "background", "edited background"] as const)(
    "checks the %s Electron preview draft against its isolated worktree", async (mode) => {
    useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId });
    const background = mode !== "foreground";
    const targetId = "32f5b7fd-1d7d-4672-9636-f0033c5e1a68";
    const ipc = vi.fn(async (channel: string) => {
      if (channel === "chat:electron-preview-available" || channel === "chat:mac-terminal-available") return { available: true };
      if (channel === "chat:mac-terminal-background-status") return background
        ? { active: true, targetId, expiresAt: Date.now() + 60_000, remaining: 2, phase: "waiting" }
        : { active: false };
      return { ok: true };
    });
    window.operator = { ...window.operator, invoke: ipc };
    const routeClient = client();
    const worktree = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_preview" } as const;
    const run = { ...snapshot.runs[0]!, executionRoot: worktree };
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record, messages: snapshot.messages, turns: snapshot.turns, runs: [run], activities: snapshot.activities,
    });
    vi.mocked(routeClient.admitTurn).mockResolvedValue({
      record, message: snapshot.messages[0]!, turn: snapshot.turns[0]!, run, admission: "accepted",
    });

    render(<CanonicalChatWorkspace client={routeClient} projectId="matrix-os" initialChatId={snapshot.chat.id}
      initialView="conversation" active catalog={providerCatalog} />);

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    const name = background ? "Draft background Electron preview" : "Request Electron preview";
    await setSharedComposerText(editor, "Keep this draft @electron");
    expect(screen.queryByRole("option", { name })).toBeNull();
    expect(editor.textContent).toBe("Keep this draft @electron");
    await setSharedComposerText(editor, "@electron");
    const option = await screen.findByRole("option", { name });
    expect(screen.queryByRole("button", { name })).toBeNull();
    if (background) fireEvent.click(option);
    else {
      expect(option.getAttribute("aria-selected")).toBe("true");
      fireEvent.keyDown(editor, { key: "Enter" });
    }
    await waitFor(() => expect(editor.textContent).toContain("MATRIX_ELECTRON_PREVIEW_V1"));
    expect(routeClient.admitTurn).not.toHaveBeenCalled();
    if (mode === "edited background") {
      await setSharedComposerText(editor, "MATRIX_ELECTRON_PREVIEW_V1 " + JSON.stringify({
        operation: "verify-sign-in-recovery", backgroundTargetId: targetId,
      }));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByText(/The worktree selection changed/)).toBeTruthy();
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledWith(snapshot.chat.id,
      expect.objectContaining({ executionRoot: worktree }), { chatScope: "project" }));
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
  });

  it.each([
    ["alone", "/mac-verification", "completed"],
    ["mention", "@mac", "completed"],
    ["slash", "/mac-verification", "completed"],
    ["files", "/mac-verification", "completed"],
    ["custom", "@mac", "recipe-required"],
    ["failed run", "@mac", "failed"],
    ["incompatible build", "@mac", "incompatible"],
  ] as const)("uses Mac Verification with an optional change request and binds the result to the accepted run (%s)", async (_mode, trigger, outcome) => {
    useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId });
    const ipc = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === "chat:electron-preview-available") return {
        available: false, verificationAvailable: !(outcome === "incompatible" && payload && "target" in Object(payload)),
      };
      if (channel === "chat:electron-preview-run") return { status: outcome === "recipe-required" ? "unavailable" : "returned" };
      return { available: false };
    });
    window.operator = { ...window.operator, invoke: ipc };
    const routeClient = client();
    const executionRoot = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_00000000000a" } as const;
    const run = {
      ...snapshot.runs[0]!, status: "completed" as const, completedAt: new Date().toISOString(),
      executionRoot,
    };
    const updatedRun = { ...run, id: "run_mac_verification_updated", turnId: "cturn_mac_verification_updated",
      status: outcome === "failed" ? outcome : "completed" as const };
    const admittedRecord = { ...record, chat: { ...record.chat, revision: record.chat.revision + 1 } };
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record, messages: snapshot.messages, turns: snapshot.turns, runs: [run], activities: [],
    });
    vi.mocked(routeClient.admitTurn).mockImplementation(async (_chatId, request) => ({
      record: admittedRecord,
      message: { ...snapshot.messages[0]!, turnId: updatedRun.turnId },
      turn: { ...snapshot.turns[0]!, id: updatedRun.turnId, clientRequestId: request.clientRequestId }, run: updatedRun, admission: "accepted",
    }));
    render(<CanonicalChatWorkspace client={routeClient} projectId="matrix-os" initialChatId={snapshot.chat.id}
      initialView="conversation" active catalog={providerCatalog} />);

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    const request = _mode === "alone" ? "Verify the current worktree changes on my Mac."
      : _mode === "files" || _mode === "custom" ? "Verify right-click Move to Trash and Undo in Files." : "Shorten the sign-in label.";
    await setSharedComposerText(editor, _mode === "alone" ? trigger : `${request} ${trigger}`);
    fireEvent.click(await screen.findByRole("option", { name: "Mac Verification", exact: true }));
    expect(await screen.findByText("Mac verification will run after this message.")).toBeTruthy();
    if (_mode === "files") fireEvent.click(screen.getByRole("button", { name: "Files Trash/Undo" }));
    await waitFor(() => expect(editor.textContent?.trim()).toBe(request));
    expect(routeClient.admitTurn).not.toHaveBeenCalled();
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    if (outcome === "incompatible") {
      expect(await screen.findByText(/Install a signed Matrix Desktop build that matches this worktree/)).toBeTruthy();
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      expect(editor.textContent?.trim()).toBe(request);
      return;
    }
    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledWith(snapshot.chat.id,
      expect.objectContaining({ executionRoot, parts: [
        { type: "text", text: request },
        { type: "text", text: expect.stringContaining("# Mac Verification") },
      ] }),
      { chatScope: "project" }));
    if (outcome === "failed") {
      expect(await screen.findByText("Mac verification skipped because the requested worktree run did not finish as expected.")).toBeTruthy();
      expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
      return;
    }
    expect(await screen.findByText(outcome === "recipe-required"
      ? /choose Files Trash\/Undo/ : "Mac verification returned to this Chat.")).toBeTruthy();
    expect(ipc.mock.calls.filter(([channel]) => channel === "chat:electron-preview-run")).toEqual([
      ["chat:electron-preview-run", { chatId: snapshot.chat.id, runId: updatedRun.id, requestKind: "verification",
        ...(_mode === "alone" ? {} : { recipeSelection: _mode === "files" ? "files-trash" : "changed-only" }) }],
    ]);
  });

  it.each([false, true])("keeps Mac Verification tied to the current send when a run starts (sent: %s)", async (sent) => {
    useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId });
    const ipc = vi.fn(async (channel: string) => channel === "chat:electron-preview-run"
      ? { status: "returned" } : { available: false, verificationAvailable: true });
    window.operator = { ...window.operator, invoke: ipc };
    const routeClient = client();
    const executionRoot = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_00000000000a" } as const;
    const run = { ...snapshot.runs[0]!, completedAt: new Date().toISOString(), executionRoot };
    const running = {
      ...run, id: "run_mac_verification_other", turnId: "cturn_mac_verification_other",
      status: "running" as const, completedAt: undefined,
    };
    const activeRecord = {
      ...record, chat: { ...record.chat, revision: record.chat.revision + 1 },
      activeRun: { runId: running.id, turnId: running.turnId, status: running.status },
    };
    const detail = { record, messages: snapshot.messages, turns: snapshot.turns, runs: [run], activities: [] };
    vi.mocked(routeClient.getDetail).mockResolvedValue(detail);
    const admission = Promise.withResolvers<Awaited<ReturnType<typeof routeClient.admitTurn>>>();
    if (sent) vi.mocked(routeClient.admitTurn).mockReturnValue(admission.promise);
    const listeners = new Set<(event: CanonicalChatInvalidation) => void>();
    const eventSource: Pick<CanonicalChatEventSource, "subscribe"> = {
      subscribe(listener) {
        listeners.add(listener);
        return { dispose: () => { listeners.delete(listener); } };
      },
    };
    render(<CanonicalChatWorkspace client={routeClient} projectId="matrix-os" initialChatId={snapshot.chat.id}
      initialView="conversation" active catalog={providerCatalog} eventSource={eventSource} />);

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    await setSharedComposerText(editor, "Shorten the sign-in label. @mac");
    fireEvent.click(await screen.findByRole("option", { name: "Mac Verification", exact: true }));
    expect(await screen.findByText("Mac verification will run after this message.")).toBeTruthy();
    await waitFor(() => expect(editor.textContent?.trim()).toBe("Shorten the sign-in label."));
    if (sent) {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledOnce());
    }
    vi.mocked(routeClient.getDetail).mockResolvedValue({ ...detail, record: activeRecord, runs: [run, running] });
    await act(async () => listeners.forEach(listener => listener({ type: "chat.full_refresh", cursor: 2 })));
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
    if (sent) {
      expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
      admission.resolve({ record: activeRecord, message: { ...snapshot.messages[0]!, turnId: running.turnId },
        turn: { ...snapshot.turns[0]!, id: running.turnId, clientRequestId: vi.mocked(routeClient.admitTurn).mock.calls[0]![1].clientRequestId }, run: running, admission: "accepted" });
      expect(await screen.findByText("Waiting for the worktree run…")).toBeTruthy();
      const completed = { ...running, status: "completed" as const, completedAt: new Date().toISOString() };
      vi.mocked(routeClient.getDetail).mockResolvedValue({ ...detail, runs: [run, completed],
        record: { ...record, chat: { ...record.chat, revision: record.chat.revision + 2 } } });
      await act(async () => listeners.forEach(listener => listener({ type: "chat.full_refresh", cursor: 3 })));
      expect(await screen.findByText("Mac verification returned to this Chat.")).toBeTruthy();
      expect(ipc.mock.calls.filter(([channel]) => channel === "chat:electron-preview-run")).toEqual([
        ["chat:electron-preview-run", { chatId: snapshot.chat.id, runId: running.id, requestKind: "verification", recipeSelection: "changed-only" }],
      ]);
      return;
    }
    expect(screen.queryByText("Mac verification will run after this message.")).toBeNull();
    expect(editor.textContent?.trim()).toBe("Shorten the sign-in label.");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.queueTurn).toHaveBeenCalledWith(
      snapshot.chat.id, expect.objectContaining({ parts: [{ type: "text", text: "Shorten the sign-in label." }] }),
    ));
    expect(routeClient.admitTurn).not.toHaveBeenCalled();
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
  });

  it.each([
    ["one-time", "original"],
    ["one-time", "altered"],
    ["background", "original"],
    ["background", "revoked"],
    ["background", "revoked with user edits"],
    ["background", "revoked elsewhere"],
    ["one-time", "edited before approval"],
  ] as const)("checks the %s Mac terminal draft against its approved worktree (%s)", async (mode, draftKind) => {
    useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId });
    const targetId = "32f5b7fd-1d7d-4672-9636-f0033c5e1a68";
    const expiresAt = Date.now() + 60_000;
    let backgroundActive = false;
    let finishApproval: ((reply: { status: "ready"; targetId: string; terminalId: string; expiresAt: number }) => void) | undefined;
    const ipc = vi.fn(async (channel: string, _args: unknown) => {
      if (channel === "chat:mac-terminal-available") return { available: true };
      if (channel === "chat:mac-terminal-background-status") return backgroundActive
        ? { active: true, targetId, expiresAt, remaining: 3, phase: "waiting" }
        : { active: false };
      if (channel === "chat:mac-terminal-background-start") {
        backgroundActive = true;
        return { status: "ready", targetId, expiresAt, remaining: 3 };
      }
      if (channel === "chat:mac-terminal-cancel") backgroundActive = false;
      if (channel === "chat:mac-terminal-prepare") {
        if (draftKind === "edited before approval") {
          return new Promise(resolve => { finishApproval = resolve; });
        }
        return { status: "ready", targetId, terminalId: "t7", expiresAt };
      }
      return { ok: true };
    });
    window.operator = { ...window.operator, invoke: ipc };
    const routeClient = client();
    const worktree = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_00000000000a" } as const;
    const run = { ...snapshot.runs[0]!, executionRoot: worktree };
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record, messages: snapshot.messages, turns: snapshot.turns, runs: [run], activities: snapshot.activities,
    });
    vi.mocked(routeClient.admitTurn).mockResolvedValue({
      record, message: snapshot.messages[0]!, turn: snapshot.turns[0]!, run, admission: "accepted",
    });

    render(<CanonicalChatWorkspace client={routeClient} projectId="matrix-os" initialChatId={snapshot.chat.id}
      initialView="conversation" active catalog={providerCatalog} />);

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    const name = mode === "background" ? "Allow background Mac checks" : "Request Mac terminal check";
    await setSharedComposerText(editor, "@mac");
    const option = await screen.findByRole("option", { name });
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(ipc).not.toHaveBeenCalledWith("chat:mac-terminal-prepare", expect.anything());
    expect(ipc).not.toHaveBeenCalledWith("chat:mac-terminal-background-start", expect.anything());
    fireEvent.click(option);
    if (draftKind === "edited before approval") {
      await waitFor(() => expect(finishApproval).toBeTypeOf("function"));
      await setSharedComposerText(editor, "Keep these changes");
      await act(async () => { finishApproval?.({ status: "ready", targetId, terminalId: "t7", expiresAt }); });
      await waitFor(() => expect(ipc).toHaveBeenCalledWith("chat:mac-terminal-cancel", { chatId: snapshot.chat.id }));
      expect(editor.textContent).toBe("Keep these changes");
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      return;
    }
    const marker = "MATRIX_MAC_TERMINAL_V1 " + JSON.stringify({
      targetId,
      action: mode === "background" ? "system-checks" : "uname",
    });
    await waitFor(() => expect(editor.textContent).toContain(marker));
    expect(ipc).toHaveBeenCalledWith(
      mode === "background" ? "chat:mac-terminal-background-start" : "chat:mac-terminal-prepare",
      { chatId: snapshot.chat.id, worktreeId: worktree.worktreeId },
    );
    expect(routeClient.admitTurn).not.toHaveBeenCalled();
    if (draftKind === "altered") {
      await setSharedComposerText(editor, marker.replace(targetId, "530f8f66-bcb7-4549-ae29-aebb4543fd60"));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByText(/The Mac terminal draft or approval changed/)).toBeTruthy();
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      return;
    }
    if (draftKind === "revoked elsewhere") {
      backgroundActive = false;
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByText(/The background Mac check approval changed/)).toBeTruthy();
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      return;
    }
    if (draftKind === "revoked" || draftKind === "revoked with user edits") {
      const edited = draftKind === "revoked with user edits";
      if (edited) await setSharedComposerText(editor, "My own draft");
      fireEvent.click(await screen.findByRole("button", { name: "Stop background Mac checks" }));
      await waitFor(() => expect(ipc).toHaveBeenCalledWith("chat:mac-terminal-cancel", { chatId: snapshot.chat.id }));
      await waitFor(() => expect(editor.textContent?.trim()).toBe(edited ? "My own draft" : ""));
      expect(routeClient.admitTurn).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledWith(snapshot.chat.id,
      expect.objectContaining({ executionRoot: worktree }), { chatScope: "project" }));
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:mac-terminal-run")).toBe(false);
  });

  it("submits live approval actions from the canonical transcript", async () => {
    const approval = createCanonicalChatFixture("approval_required").snapshot;
    const approvalRecord = {
      chat: {
        ...approval.chat,
        providerBinding: undefined,
        activeRun: undefined,
        project: undefined,
      },
      projectId: "matrix-os",
      providerBinding: approval.chat.providerBinding,
      activeRun: approval.chat.activeRun,
    };
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [approvalRecord] });
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record: approvalRecord,
      messages: approval.messages,
      turns: approval.turns,
      runs: approval.runs,
      activities: [...approval.activities, {
        id: "activity_approval_action",
        chatId: approval.chat.id,
        runId: approval.runs[0]!.id,
        occurredAt: approval.runs[0]!.updatedAt,
        type: "approval.requested",
        approvalId: "appr_command",
        title: "Run command",
        risk: "medium",
        allowedDecisions: ["approve", "decline"],
      }],
    });
    vi.mocked(routeClient.submitApproval).mockResolvedValue({
      approvalId: "appr_command",
      decision: "approve",
      submission: "accepted",
    });

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={approval.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Approve Run command" }));

    await waitFor(() => expect(routeClient.submitApproval).toHaveBeenCalledWith(
      approval.chat.id,
      approval.runs[0]!.id,
      "appr_command",
      { clientRequestId: expect.any(String), decision: "approve" },
    ));
  });

  it.each([
    ["Global", null, undefined],
    ["Project", "matrix-os", "Matrix OS"],
  ] as const)("keeps %s prompt suggestions after a Terminal pre-creates the draft Chat", async (
    _scope,
    projectId,
    projectLabel,
  ) => {
    const onActiveChatChanged = vi.fn();
    const routeClient = client();
    const view = render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId={projectId}
        projectLabel={projectLabel}
        active
        catalog={providerCatalog}
        externalNavigation
        initialView="draft"
        onActiveChatChanged={onActiveChatChanged}
      />,
    );

    expect(await screen.findByRole("textbox", { name: "Start a chat" })).toBeTruthy();

    view.rerender(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId={projectId}
        projectLabel={projectLabel}
        active
        catalog={providerCatalog}
        externalNavigation
        initialChatId={snapshot.chat.id}
        initialView="draft"
        onActiveChatChanged={onActiveChatChanged}
      />,
    );

    await waitFor(() => expect(routeClient.getDetail).toHaveBeenCalledWith(snapshot.chat.id, { limit: 200 }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(screen.getByRole("button", { name: "Explore and understand code" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();
    expect(onActiveChatChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["Global", null, "Global chats"],
    ["Project", "matrix-os", "Project chats"],
  ] as const)("suppresses the legacy %s navigation when an external rail owns Chat selection", async (
    _name,
    projectId,
    navigationLabel,
  ) => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={projectId}
        projectLabel={projectId ? "Matrix OS" : undefined}
        active
        catalog={providerCatalog}
        externalNavigation
      />,
    );

    expect(await screen.findByRole("region", { name: projectId ? "Project Chat" : "Global Chat" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: navigationLabel })).toBeNull();
  });

  it("matches the Figma typography for the Global Chat rail and starter actions", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    const heading = screen.getByRole("heading", { name: "Chats" });
    expect(heading.className).toContain("text-[16px]");
    expect(heading.className).toContain("font-medium");
    expect(heading.className).toContain("leading-[16px]");
    expect(heading.className).toContain("tracking-[-0.4px]");

    const chat = await screen.findByRole("button", { name: snapshot.chat.title });
    const chatTitle = within(chat).getByText(snapshot.chat.title);
    const activity = chat.parentElement?.querySelector("time");
    expect(chatTitle.className).toContain("text-[14px]");
    expect(chatTitle.className).toContain("leading-[20px]");
    expect(activity?.className).toContain("text-[12px]");
    expect(activity?.className).toContain("leading-[16px]");
    expect(activity?.className).toContain("tracking-[0.12px]");

    const starter = screen.getByRole("button", { name: "Explore and understand code" });
    const starterLabel = within(starter).getByText("Explore and understand code");
    expect(starterLabel.className).toContain("text-[14px]");
    expect(starterLabel.className).toContain("font-medium");
    expect(starterLabel.className).toContain("leading-[18px]");
  });

  it("uses the same explicit typography contract in the Project Chat rail", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
      />,
    );

    const heading = screen.getByRole("heading", { name: "Matrix OS" });
    expect(heading.className).toContain("text-[14px]");
    expect(heading.className).toContain("font-semibold");
    expect(heading.className).toContain("leading-[20px]");

    const chat = await screen.findByRole("button", { name: snapshot.chat.title });
    const chatTitle = within(chat).getByText(snapshot.chat.title);
    const preview = within(chat).getByText(snapshot.chat.lastMessagePreview!);
    expect(chatTitle.className).toContain("text-[14px]");
    expect(chatTitle.className).toContain("leading-[20px]");
    expect(preview.className).toContain("text-[12px]");
    expect(preview.className).toContain("leading-[16px]");

    expect(screen.queryByRole("heading", { name: "What should we build today?" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();
  });

  it("uses a single-column New Chat layout at the OS View minimum width", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    await screen.findByRole("button", { name: "Explore and understand code" });
    act(() => resizeChatWorkspace(440));

    const workspace = document.querySelector<HTMLElement>('[data-slot="canonical-chat-workspace"]');
    const index = screen.getByRole("complementary", { name: "Global chats" }).parentElement;
    const starters = document.querySelector<HTMLElement>('[data-slot="chat-starter-cards"]');
    const starterScroll = document.querySelector<HTMLElement>('[data-slot="chat-starter-scroll"]');
    const starterStack = document.querySelector<HTMLElement>('[data-slot="chat-starter-stack"]');
    const composer = document.querySelector<HTMLElement>('[data-slot="shared-chat-composer"] .prompt-card');
    const newChatContent = document.querySelector<HTMLElement>('[data-slot="chat-new-chat-content"]');
    expect(workspace?.getAttribute("data-layout")).toBe("narrow");
    expect(workspace?.className).toContain("flex-col");
    expect(index?.getAttribute("data-layout")).toBe("narrow");
    expect(starters?.className).toContain("grid-cols-1");
    expect(screen.getByRole("button", { name: "Explore and understand code" }).className).toContain("min-h-10");
    expect(starterScroll?.className).toContain("overflow-y-auto");
    expect(starterScroll?.className).toContain("items-start");
    expect(starterStack?.className).toContain("my-auto");
    expect(starterScroll?.style.scrollbarGutter).toBe("stable both-edges");
    // The whole screen scrolls once a tall composer outgrows it, so Send stays reachable.
    expect(newChatContent?.className).toContain("overflow-y-auto");
    expect(composer?.getAttribute("data-layout")).toBe("narrow");
  });

  it("keeps an existing conversation usable at the OS View minimum width", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    await screen.findByRole("textbox", { name: "Reply to chat" });
    act(() => resizeChatWorkspace(440));

    const workspace = document.querySelector<HTMLElement>('[data-slot="canonical-chat-workspace"]');
    const index = screen.getByRole("complementary", { name: "Global chats" }).parentElement;
    const composer = document.querySelector<HTMLElement>('[data-slot="shared-chat-composer"] .prompt-card');
    expect(workspace?.getAttribute("data-layout")).toBe("narrow");
    expect(workspace?.className).toContain("flex-col");
    expect(index?.getAttribute("data-layout")).toBe("narrow");
    expect(screen.getByRole("region", { name: "Messages" })).toBeTruthy();
    expect(composer?.getAttribute("data-layout")).toBe("narrow");
  });

  it("keeps Global Chat history visible while starting a draft and reopening an existing Chat", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    expect(screen.getByRole("complementary", { name: "Global chats" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();

    const existingChat = screen.getByRole("button", { name: snapshot.chat.title });
    fireEvent.click(existingChat);
    expect(screen.getByRole("complementary", { name: "Global chats" })).toBeTruthy();
    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();
    expect(existingChat.getAttribute("aria-current")).toBe("true");
    expect(existingChat.style.background).toBe("var(--bg-selected)");
  });

  it("focuses the prompt when the surrounding Chat shell requests it", async () => {
    act(() => useCodingAgentWorkspace.getState().requestComposerFocus());
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId={null}
        initialView="draft"
        active
        catalog={providerCatalog}
      />,
    );
    const prompt = await screen.findByRole("textbox", { name: "Start a chat" });

    await waitFor(() => expect(document.activeElement).toBe(prompt));
  });

  it("keeps the focused prompt editable during a background full refresh", async () => {
    const listeners: Array<(event: CanonicalChatInvalidation) => void> = [];
    const eventSource: Pick<CanonicalChatEventSource, "subscribe"> = {
      subscribe(next) {
        listeners.push(next);
        return { dispose: () => {
          const index = listeners.indexOf(next);
          if (index !== -1) listeners.splice(index, 1);
        } };
      },
    };
    let resolveRefresh!: (value: { items: typeof record[] }) => void;
    const refresh = new Promise<{ items: typeof record[] }>((resolve) => {
      resolveRefresh = resolve;
    });
    const routeClient = client();
    const { unmount } = render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        initialChatId={record.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
        eventSource={eventSource}
      />,
    );
    const prompt = await screen.findByRole("textbox", { name: "Reply to chat" });
    prompt.focus();
    vi.mocked(routeClient.list).mockImplementationOnce(() => refresh);

    act(() => listeners.slice().forEach((listener) => listener({ type: "chat.full_refresh", cursor: 2 })));
    await waitFor(() => expect(routeClient.list).toHaveBeenCalledTimes(2));

    expect(prompt.getAttribute("contenteditable")).toBe("true");
    expect(document.activeElement).toBe(prompt);
    await act(async () => resolveRefresh({ items: [record] }));
    unmount();
    expect(listeners).toEqual([]);
  });

  it("reveals a delete action on Chat row hover and removes the confirmed Chat", async () => {
    const chatClient = client();
    vi.mocked(chatClient.delete).mockResolvedValue({
      chatId: record.chat.id,
      deletedAt: "2026-08-26T12:00:00.000Z",
    });
    render(
      <CanonicalChatWorkspace
        client={chatClient}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    const row = await screen.findByRole("button", { name: snapshot.chat.title });
    fireEvent.mouseEnter(row.parentElement!);
    fireEvent.click(screen.getByRole("button", { name: `Delete ${snapshot.chat.title}` }));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));

    await waitFor(() => expect(chatClient.delete).toHaveBeenCalledWith(
      record.chat.id,
      expect.stringMatching(/^req_/),
    ));
    await waitFor(() => expect(screen.queryByRole("button", { name: snapshot.chat.title })).toBeNull());
  });

  it("shows a compact loading status without an empty outlined Chat-list panel", async () => {
    let resolveList!: (value: { items: typeof record[] }) => void;
    const loadingClient = client();
    vi.mocked(loadingClient.list).mockImplementation(() => new Promise((resolve) => {
      resolveList = resolve;
    }));

    const { container } = render(
      <CanonicalChatWorkspace
        client={loadingClient}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    const status = await screen.findByRole("status", { name: "Loading chats" });
    expect(status.textContent).toContain("Loading chats");
    expect(status.className).not.toContain("border");
    expect(container.querySelectorAll(".animate-pulse")).toHaveLength(0);

    await act(async () => resolveList({ items: [record] }));
  });

  it("reconciles a stale provider-default selection with the live Gateway catalog", async () => {
    const staleRecord = {
      ...record,
      chat: {
        ...record.chat,
        currentSelection: {
          instanceId: "codex_fixture",
          model: "provider-default",
        },
      },
    };
    const staleClient = client();
    vi.mocked(staleClient.list).mockResolvedValue({ items: [staleRecord] });
    vi.mocked(staleClient.getDetail).mockResolvedValue({
      record: staleRecord,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    });

    render(
      <CanonicalChatWorkspace
        client={staleClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
      />,
    );

    const modelPicker = await screen.findByRole("button", { name: "Choose model and provider" });
    await waitFor(() => expect(modelPicker.textContent).toContain("GPT-5.6-Sol"));
    expect(modelPicker.textContent).not.toContain("Provider default");
  });

  it("shows the current Project on the shared composer before a Chat exists", async () => {
    const emptyClient = client();
    vi.mocked(emptyClient.list).mockResolvedValue({ items: [] });

    render(
      <CanonicalChatWorkspace
        client={emptyClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
      />,
    );

    expect(await screen.findByRole("button", { name: "Project Matrix OS" })).toBeTruthy();
  });

  it("lets a Global New Chat choose its Project before the Chat is created", async () => {
    const emptyClient = client();
    vi.mocked(emptyClient.list).mockResolvedValue({ items: [] });
    useBoard.setState({
      projects: [{ id: "project_1", slug: "matrix-os", name: "Matrix OS", kind: "folder" }],
    });
    const api = {
      baseUrl: "https://matrix.test",
      get: vi.fn(),
      getText: vi.fn(),
      getBlob: vi.fn(),
      post: vi.fn(),
      postBytes: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      putBytes: vi.fn(),
      delete: vi.fn(),
      putText: vi.fn(),
    } as never;
    useConnection.setState({ api });

    render(
      <CanonicalChatWorkspace
        api={api}
        client={emptyClient}
        projectId={null}
        active
        catalog={providerCatalog}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add to project" }));
    fireEvent.click(await screen.findByRole("option", { name: "Matrix OS, Folder" }));

    expect(await screen.findByRole("button", { name: "Project Matrix OS" })).toBeTruthy();
  });

  it("opens a Global draft in its selected Project after the first Turn is admitted", async () => {
    const emptyClient = client();
    vi.mocked(emptyClient.list).mockResolvedValue({ items: [] });
    const createdRecord = {
      ...record,
      chat: { ...record.chat, revision: 0, messageCount: 0 },
      projectId: "project_1",
      providerBinding: undefined,
    };
    const admittedRecord = { ...record, projectId: "project_1" };
    vi.mocked(emptyClient.create).mockResolvedValue(createdRecord);
    vi.mocked(emptyClient.admitTurn).mockResolvedValue({
      record: admittedRecord,
      message: snapshot.messages[0],
      turn: snapshot.turns[0],
      run: snapshot.runs[0],
      admission: "accepted",
    });
    useBoard.setState({
      projects: [{ id: "project_1", slug: "matrix-os", name: "Matrix OS", kind: "folder" }],
    });
    const api = {
      baseUrl: "https://matrix.test",
      get: vi.fn(),
      getText: vi.fn(),
      getBlob: vi.fn(),
      post: vi.fn(),
      postBytes: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      putBytes: vi.fn(),
      delete: vi.fn(),
      putText: vi.fn(),
    } as never;
    useConnection.setState({ api });
    const onProjectChanged = vi.fn();
    const onActiveChatChanged = vi.fn();

    render(
      <CanonicalChatWorkspace
        api={api}
        client={emptyClient}
        projectId={null}
        active
        catalog={providerCatalog}
        onProjectChanged={onProjectChanged}
        onActiveChatChanged={onActiveChatChanged}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to project" }));
    fireEvent.click(screen.getByRole("option", { name: "Matrix OS, Folder" }));
    await setSharedComposerText(screen.getByRole("textbox", { name: "Start a chat" }), "Inspect Matrix OS");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onProjectChanged).toHaveBeenCalledWith(
      snapshot.chat.id,
      "project_1",
      snapshot.chat.title,
    ));
    expect(onActiveChatChanged).not.toHaveBeenCalledWith(snapshot.chat.id, expect.anything());
  });

  it("renders the shared inspector slot beside the canonical Chat surface", async () => {
    render(
      <CanonicalChatWorkspace
        client={client()}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
        inspector={<aside aria-label="Conversation tools">Inspector</aside>}
      />,
    );

    expect(await screen.findByRole("region", { name: "Project Chat" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Conversation tools" })).toBeTruthy();
  });

  it("makes the Chat surface inert while a narrow inspector pane is exclusive", async () => {
    const { container } = render(
      <CanonicalChatWorkspace
        client={client()}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
        inspectorExclusive
        inspector={<aside aria-label="Conversation tools">Inspector</aside>}
      />,
    );

    await screen.findByRole("button", { name: snapshot.chat.title });
    const chat = container.querySelector<HTMLElement>("[data-slot='shared-chat-surface']");
    expect(chat).toBeTruthy();
    expect(chat?.getAttribute("aria-hidden")).toBe("true");
    expect(chat?.hasAttribute("inert")).toBe(true);
    expect(chat?.hidden).toBe(true);
    expect(screen.getByRole("complementary", { name: "Conversation tools" })).toBeTruthy();
  });

  it("shows a conversation loading state instead of flashing the New Chat hero", async () => {
    let resolveDetail!: (value: Awaited<ReturnType<CanonicalChatClient["getDetail"]>>) => void;
    const delayedClient = client();
    vi.mocked(delayedClient.getDetail).mockImplementation(() => new Promise((resolve) => {
      resolveDetail = resolve;
    }));

    render(
      <CanonicalChatWorkspace
        client={delayedClient}
        projectId={null}
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    expect(await screen.findByRole("status", { name: "Loading chat" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "What should we build today?" })).toBeNull();

    await act(async () => resolveDetail({
      record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    }));
  });

  it("keeps Project New chat detached from the first existing Chat after route sync", async () => {
    const routeClient = client();

    function Harness() {
      const [activeChatId, setActiveChatId] = useState<string | null>(snapshot.chat.id);
      return (
        <CanonicalChatWorkspace
          client={routeClient}
          projectId="matrix-os"
          projectLabel="Matrix OS"
          initialChatId={activeChatId ?? undefined}
          active
          catalog={providerCatalog}
          onActiveChatChanged={(chatId) => setActiveChatId(chatId)}
        />
      );
    }

    render(<Harness />);

    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();
    expect(routeClient.list).toHaveBeenCalledTimes(1);
    expect(routeClient.getDetail).toHaveBeenCalledTimes(1);
  });

  it("does not report stale detail after switching between Chats in the same Project", async () => {
    const firstChatId = snapshot.chat.id;
    const secondChatId = "chat_same_project_second";
    const secondRecord = {
      ...record,
      chat: { ...record.chat, id: secondChatId, title: "Second project chat" },
    };
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [record, secondRecord] });
    vi.mocked(routeClient.getDetail).mockImplementation(async (chatId) => ({
      record: chatId === secondChatId ? secondRecord : record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    }));
    const reportedIds: string[] = [];

    function Harness() {
      const [activeChatId, setActiveChatId] = useState(firstChatId);
      return (
        <>
          <button type="button" onClick={() => setActiveChatId(secondChatId)}>Switch project chat</button>
          <CanonicalChatWorkspace
            client={routeClient}
            projectId="matrix-os"
            projectLabel="Matrix OS"
            initialChatId={activeChatId}
            active
            externalNavigation
            catalog={providerCatalog}
            onActiveChatChanged={(chatId) => {
              if (!chatId) return;
              reportedIds.push(chatId);
              setActiveChatId(chatId);
            }}
          />
        </>
      );
    }

    render(<Harness />);

    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch project chat" }));

    await waitFor(() => expect(routeClient.getDetail).toHaveBeenCalledWith(secondChatId, { limit: 200 }));
    await waitFor(() => expect(reportedIds).toContain(secondChatId));
    expect(reportedIds).not.toContain(firstChatId);
    expect(vi.mocked(routeClient.getDetail).mock.calls.at(-1)?.[0]).toBe(secondChatId);
  });

  it("keeps an independent unsent prompt for each Chat", async () => {
    const firstChatId = snapshot.chat.id;
    const secondChatId = "chat_with_independent_draft";
    const secondRecord = {
      ...record,
      chat: { ...record.chat, id: secondChatId, title: "Independent draft chat" },
    };
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [record, secondRecord] });
    vi.mocked(routeClient.getDetail).mockImplementation(async (chatId) => ({
      record: chatId === secondChatId ? secondRecord : record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    }));
    vi.mocked(routeClient.admitTurn).mockResolvedValue({
      record: { ...record, chat: { ...record.chat, revision: record.chat.revision + 1 } },
      message: { ...snapshot.messages[0]!, id: "message_independent_draft" },
      turn: {
        ...snapshot.turns[0]!,
        id: "turn_independent_draft",
        userMessageId: "message_independent_draft",
      },
      run: {
        ...snapshot.runs[0]!,
        id: "run_independent_draft",
        turnId: "turn_independent_draft",
      },
      admission: "accepted",
    });

    const view = render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={firstChatId}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    await setSharedComposerText(editor, "1");
    fireEvent.click(screen.getByRole("button", { name: secondRecord.chat.title }));
    await waitFor(() => expect(routeClient.getDetail).toHaveBeenCalledWith(secondChatId, { limit: 200 }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe(""));

    await setSharedComposerText(screen.getByRole("textbox", { name: "Reply to chat" }), "2");
    fireEvent.click(screen.getByRole("button", { name: record.chat.title }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe("1"));

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Start a chat" }).textContent).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: record.chat.title }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe("1"));

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: secondRecord.chat.title }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe("2"));

    const replacementClient = client();
    vi.mocked(replacementClient.list).mockResolvedValue({ items: [record, secondRecord] });
    vi.mocked(replacementClient.getDetail).mockResolvedValue({
      record: secondRecord,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    });
    view.rerender(
      <CanonicalChatWorkspace
        client={replacementClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={secondChatId}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Reply to chat" }).textContent).toBe(""));
  });

  it("does not let stale Global Chat detail overwrite a requested New Chat draft", async () => {
    const routeClient = client();
    const reportedIds: Array<string | null> = [];

    function Harness() {
      const [route, setRoute] = useState<{
        chatId?: string;
        view: "draft" | "conversation";
      }>({ chatId: snapshot.chat.id, view: "conversation" });
      return (
        <CanonicalChatWorkspace
          client={routeClient}
          projectId={null}
          initialChatId={route.chatId}
          initialView={route.view}
          active
          catalog={providerCatalog}
          onActiveChatChanged={(chatId) => {
            reportedIds.push(chatId);
            setRoute(chatId
              ? { chatId, view: "conversation" }
              : { view: "draft" });
          }}
        />
      );
    }

    render(<Harness />);

    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "New chat" }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();
    expect(reportedIds).toEqual([null]);
  });

  it("does not let the previous Chat detail revert an external route change", async () => {
    const nextRecord = {
      ...record,
      chat: {
        ...record.chat,
        id: "chat_next_route",
        title: "Next routed chat",
        revision: Math.max(0, record.chat.revision - 1),
      },
    };
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [record, nextRecord] });
    vi.mocked(routeClient.getDetail).mockImplementation(async (chatId) => {
      if (chatId === nextRecord.chat.id) return new Promise(() => undefined);
      return {
        record,
        messages: snapshot.messages,
        turns: snapshot.turns,
        runs: snapshot.runs,
        activities: snapshot.activities,
      };
    });
    let navigate!: (chatId: string) => void;
    let routedChatId = record.chat.id;

    function Harness() {
      const [chatId, setChatId] = useState(record.chat.id);
      useLayoutEffect(() => {
        navigate = setChatId;
        routedChatId = chatId;
      }, [chatId]);
      return (
        <CanonicalChatWorkspace
          client={routeClient}
          projectId={null}
          initialChatId={chatId}
          initialView="conversation"
          active
          catalog={providerCatalog}
          externalNavigation
          onActiveChatChanged={(nextChatId) => {
            if (nextChatId) setChatId(nextChatId);
          }}
        />
      );
    }

    render(<Harness />);
    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();

    act(() => navigate(nextRecord.chat.id));
    await waitFor(() => expect(routeClient.getDetail).toHaveBeenCalledWith(
      nextRecord.chat.id,
      { limit: 200 },
    ));

    expect(routedChatId).toBe(nextRecord.chat.id);
  });

  it.each([
    ["starting another Chat in the same Project", false],
    ["deleting the last Chat in the Project", true],
  ] as const)("keeps New Chat visible after %s", async (_scenario, emptyProject) => {
    const routeClient = client();
    const reportedIds: Array<string | null> = [];

    function Harness() {
      const [route, setRoute] = useState<{
        chatId?: string;
        view: "draft" | "conversation";
      }>({ chatId: snapshot.chat.id, view: "conversation" });
      return (
        <>
          <button type="button" onClick={() => {
            if (emptyProject) vi.mocked(routeClient.list).mockResolvedValue({ items: [] });
            setRoute({ view: "draft" });
          }}>Open project draft</button>
          <CanonicalChatWorkspace
            client={routeClient}
            projectId="matrix-os"
            projectLabel="Matrix OS"
            initialChatId={route.chatId}
            initialView={route.view}
            active
            externalNavigation
            catalog={providerCatalog}
            onActiveChatChanged={(chatId) => {
              reportedIds.push(chatId);
              if (chatId) setRoute({ chatId, view: "conversation" });
            }}
          />
        </>
      );
    }

    render(<Harness />);

    expect(await screen.findByRole("textbox", { name: "Reply to chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open project draft" }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });

    expect(screen.getByRole("textbox", { name: "Start a chat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Explore and understand code" })).toBeTruthy();
    expect(reportedIds).toEqual([]);
  });

  it("does not submit uploaded attachments after the selected runtime changes", async () => {
    let resolveUpload!: (value: { ok: true; path: string; size: number }) => void;
    const api = {
      baseUrl: "https://matrix.test",
      get: vi.fn(),
      getText: vi.fn(),
      getBlob: vi.fn(),
      post: vi.fn(),
      postBytes: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      putBytes: vi.fn(() => new Promise((resolve) => { resolveUpload = resolve; })),
      delete: vi.fn(),
      putText: vi.fn(),
    } as never;
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [] });
    const onActiveChatChanged = vi.fn();
    render(
      <CanonicalChatWorkspace
        api={api}
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        active
        catalog={providerCatalog}
        onActiveChatChanged={onActiveChatChanged}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Start a chat" });
    await setSharedComposerText(editor, "Inspect the attachment");
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.putBytes).toHaveBeenCalledTimes(1));

    advanceRuntimeGeneration();
    await act(async () => {
      const uploadPath = vi.mocked(api.putBytes).mock.calls[0]?.[0] as string;
      const path = decodeURIComponent(uploadPath.split("path=")[1] ?? "");
      resolveUpload({
        ok: true,
        path,
        size: file.size,
      });
    });

    await waitFor(() => expect(routeClient.admitTurn).not.toHaveBeenCalled());
    expect(routeClient.create).not.toHaveBeenCalled();
    expect(onActiveChatChanged).not.toHaveBeenCalled();
  });

  it("submits uploaded screenshots as canonical image attachments with a safe owner reference", async () => {
    const api = {
      baseUrl: "https://matrix.test",
      get: vi.fn(),
      getText: vi.fn(),
      getBlob: vi.fn(),
      post: vi.fn(),
      postBytes: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      putBytes: vi.fn(async (url: string, file: File) => ({
        ok: true,
        path: decodeURIComponent(url.split("path=")[1] ?? ""),
        size: file.size,
      })),
      delete: vi.fn(),
      putText: vi.fn(),
    } as never;
    const routeClient = client();
    vi.mocked(routeClient.admitTurn).mockResolvedValue({
      record,
      message: snapshot.messages[0]!,
      turn: snapshot.turns[0]!,
      run: snapshot.runs[0]!,
      admission: "accepted",
    });
    render(
      <CanonicalChatWorkspace
        api={api}
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    await setSharedComposerText(editor, "Inspect this screenshot");
    const file = new File(["png bytes"], "Screenshot.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalled());
    const request = vi.mocked(routeClient.admitTurn).mock.calls[0]![1];
    expect(request.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: "Inspect this screenshot" }),
      expect.objectContaining({
        type: "attachment_reference",
        attachmentId: expect.stringMatching(/^desktop_upload_/),
        kind: "image",
        label: "Screenshot.png",
        mimeType: "image/png",
        ownerReference: expect.stringMatching(/^temporary\/desktop-chat\/.+-Screenshot\.png$/),
      }),
    ]));
    expect(request.parts).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "resource_reference" }),
    ]));
  });

  it("uses Codex-style Stop/Send queueing with an attached compact queue card", async () => {
    const running = createCanonicalChatFixture("running").snapshot;
    const activeRunRecord = {
      ...running.runs[0]!,
      capabilitySnapshot: {
        ...running.runs[0]!.capabilitySnapshot,
        steering: "same_run" as const,
      },
    };
    const runningRecord = {
      chat: {
        id: running.chat.id,
        ownerScope: running.chat.ownerScope,
        title: running.chat.title,
        lifecycle: running.chat.lifecycle,
        attention: running.chat.attention,
        revision: running.chat.revision,
        messageCount: running.chat.messageCount,
        lastMessagePreview: running.chat.lastMessagePreview,
        currentSelection: running.chat.currentSelection,
        createdAt: running.chat.createdAt,
        updatedAt: running.chat.updatedAt,
      },
      projectId: "matrix-os",
      providerBinding: running.chat.providerBinding,
      activeRun: running.chat.activeRun,
    };
    const queuedTurn = (id: string, position: number, text: string) => ({
      id,
      chatId: running.chat.id,
      clientRequestId: `req_${id}`,
      position,
      parts: [{ type: "text" as const, text }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" },
      createdAt: "2026-08-31T02:00:00.000Z",
      updatedAt: "2026-08-31T02:00:00.000Z",
    });
    const first = queuedTurn("qturn_workspace_1", 1, "First queued turn");
    const second = queuedTurn("qturn_workspace_2", 2, "Second queued turn");
    const editedSecond = { ...second, parts: [{ type: "text" as const, text: "Edited second queued turn" }] };
    const third = queuedTurn("qturn_workspace_3", 3, "Third queued turn");
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [runningRecord] });
    // Like the gateway, each accepted change moves the Chat on for the next read.
    let server = { revision: running.chat.revision, queuedTurns: [first, second], messages: running.messages };
    const accept = (queuedTurns: typeof server.queuedTurns, messages = server.messages) => {
      server = { revision: server.revision + 1, queuedTurns, messages };
    };
    vi.mocked(routeClient.getDetail).mockImplementation(async () => ({
      record: { ...runningRecord, chat: { ...runningRecord.chat, revision: server.revision } },
      messages: server.messages,
      turns: running.turns,
      runs: [activeRunRecord],
      activities: running.activities,
      queuedTurns: server.queuedTurns,
    }));
    let finishSteer!: (value: Awaited<ReturnType<CanonicalChatClient["steerQueuedTurn"]>>) => void;
    const steering = new Promise<Awaited<ReturnType<CanonicalChatClient["steerQueuedTurn"]>>>((resolve) => {
      finishSteer = resolve;
    });
    vi.mocked(routeClient.steerQueuedTurn).mockReturnValue(steering);
    const steered = {
      runId: activeRunRecord.id,
      turnId: activeRunRecord.turnId,
      message: {
        id: "msg_workspace_steer",
        chatId: running.chat.id,
        seq: 2,
        role: "user",
        state: "committed",
        turnId: activeRunRecord.turnId,
        runId: activeRunRecord.id,
        parts: first.parts,
        createdAt: "2026-08-31T02:00:01.000Z",
      },
      steering: "accepted" as const,
    };
    let finishQueue!: (value: Awaited<ReturnType<CanonicalChatClient["queueTurn"]>>) => void;
    const queueMutation = new Promise<Awaited<ReturnType<CanonicalChatClient["queueTurn"]>>>((resolve) => {
      finishQueue = resolve;
    });
    vi.mocked(routeClient.queueTurn).mockReturnValue(queueMutation);
    vi.mocked(routeClient.updateQueuedTurn).mockImplementation(async () => {
      accept([first, editedSecond, third]);
      return { queuedTurn: editedSecond };
    });
    let finishReorder!: (value: Awaited<ReturnType<CanonicalChatClient["reorderQueuedTurns"]>>) => void;
    const reorderMutation = new Promise<Awaited<ReturnType<CanonicalChatClient["reorderQueuedTurns"]>>>((resolve) => {
      finishReorder = resolve;
    });
    vi.mocked(routeClient.reorderQueuedTurns).mockReturnValue(reorderMutation);
    vi.mocked(routeClient.cancelQueuedTurn).mockImplementation(async () => {
      accept([first, third]);
      return { queuedTurnId: second.id, queueDepth: 2, cancellation: "cancelled" };
    });

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={running.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    const queuePanel = await screen.findByRole("region", { name: "Queued turns" });
    expect(queuePanel.getAttribute("data-attached-to-composer")).toBe("true");
    expect(queuePanel.getAttribute("data-queue-card-style")).toBe("codex");
    expect(queuePanel.getAttribute("data-queue-density")).toBe("compact");
    expect(within(queuePanel).getAllByRole("listitem")[0]?.className).toContain("min-h-10");
    expect(screen.queryByText("Up next")).toBeNull();
    expect(screen.queryByText("2 turns")).toBeNull();
    expect(screen.getByText("First queued turn")).toBeTruthy();
    expect(screen.getByText("Second queued turn")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Steer current run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue next" })).toBeNull();

    await setSharedComposerText(editor, "Third queued turn");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.queueTurn).toHaveBeenCalledWith(
      running.chat.id,
      expect.objectContaining({ parts: [{ type: "text", text: "Third queued turn" }] }),
    ));
    expect(editor.textContent).toBe("Third queued turn");
    expect(within(queuePanel).queryByText("Third queued turn")).toBeNull();
    accept([first, second, third]);
    finishQueue({ queuedTurn: third, queueDepth: 3 });
    await waitFor(() => expect(within(queuePanel).getByText("Third queued turn")).toBeTruthy());
    expect(editor.textContent).toBe("");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions for Second queued turn" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit Second queued turn" }));
    await waitFor(() => expect(editor.textContent).toContain("Second queued turn"));
    await setSharedComposerText(editor, "Edited second queued turn");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(routeClient.updateQueuedTurn).toHaveBeenCalledWith(
      running.chat.id,
      second.id,
      expect.objectContaining({ parts: [{ type: "text", text: "Edited second queued turn" }] }),
    ));

    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions for Edited second queued turn" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "Edit Edited second queued turn" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Move .* (up|down)/ })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    const firstDragHandle = screen.getByRole("button", { name: "Reorder First queued turn" });
    const secondRow = screen.getByText("Edited second queued turn").closest("li");
    if (!secondRow) throw new Error("Second queued turn row not found");
    const dataTransfer = {
      dropEffect: "none",
      effectAllowed: "none",
      setData: vi.fn(),
    } as unknown as DataTransfer;
    fireEvent.dragStart(firstDragHandle, { dataTransfer });
    fireEvent.dragOver(secondRow, { dataTransfer });
    fireEvent.drop(secondRow, { dataTransfer });
    expect(within(queuePanel).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      expect.stringContaining("Edited second queued turn"),
      expect.stringContaining("First queued turn"),
      expect.stringContaining("Third queued turn"),
    ]);
    await waitFor(() => expect(routeClient.reorderQueuedTurns).toHaveBeenCalledWith(
      running.chat.id,
      expect.objectContaining({ queuedTurnIds: [second.id, first.id, third.id] }),
    ));
    accept([editedSecond, first, third]);
    finishReorder({ queuedTurns: [editedSecond, first, third] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Reorder First queued turn" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Cancel Edited second queued turn" }));
    await waitFor(() => expect(routeClient.cancelQueuedTurn).toHaveBeenCalledWith(
      running.chat.id,
      second.id,
      expect.objectContaining({ baseRevision: running.chat.revision + 3 }),
    ));

    fireEvent.click(screen.getByRole("button", { name: "Steer First queued turn" }));
    expect(within(queuePanel).getByText("First queued turn")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Steering First queued turn" })).toBeTruthy();
    expect(within(screen.getByRole("log")).queryByText("First queued turn")).toBeNull();
    expect(routeClient.steerQueuedTurn).toHaveBeenCalledTimes(1);
    // An active Run is read again every 2 s, so a slow test can see the gateway's answer from here on.
    accept([third], [...running.messages, steered.message]);
    finishSteer(steered);
    await waitFor(() => expect(routeClient.steerQueuedTurn).toHaveBeenCalledWith(
      running.chat.id,
      activeRunRecord.id,
      first.id,
      expect.objectContaining({ expectedTurnId: activeRunRecord.turnId }),
    ));
    await waitFor(() => expect(within(queuePanel).queryByText("First queued turn")).toBeNull());
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("First queued turn")).toBeTruthy());
  });

  it("keeps Steer visible for a queued turn when no steerable Run is currently loaded", async () => {
    const queuedTurn = {
      id: "qturn_workspace_waiting",
      chatId: snapshot.chat.id,
      clientRequestId: "req_qturn_workspace_waiting",
      position: 1,
      parts: [{ type: "text" as const, text: "Waiting queued turn" }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" },
      createdAt: "2026-08-31T02:00:00.000Z",
      updatedAt: "2026-08-31T02:00:00.000Z",
    };
    const routeClient = client();
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
      queuedTurns: [queuedTurn],
    });

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const steer = await screen.findByRole("button", { name: "Steer Waiting queued turn" });
    expect((steer as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(["@mac", "/mac-verification"])("saves a queued edit without offering Mac Verification (%s) after its Run ends", async (trigger) => {
    useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId });
    const ipc = vi.fn(async (_channel: string) => ({ available: false, verificationAvailable: true }));
    window.operator = { ...window.operator, invoke: ipc };
    const executionRoot = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_00000000000a" } as const;
    const run = { ...snapshot.runs[0]!, completedAt: new Date().toISOString(), executionRoot };
    const queuedTurn = {
      id: "qturn_workspace_edit_after_run",
      chatId: snapshot.chat.id,
      clientRequestId: "req_qturn_workspace_edit_after_run",
      position: 1,
      parts: [{ type: "text" as const, text: "Original queued turn" }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" },
      createdAt: "2026-08-31T02:00:00.000Z",
      updatedAt: "2026-08-31T02:00:00.000Z",
    };
    const routeClient = client();
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: [run],
      activities: snapshot.activities,
      queuedTurns: [queuedTurn],
    });
    vi.mocked(routeClient.updateQueuedTurn).mockResolvedValue({
      queuedTurn: {
        ...queuedTurn,
        parts: [{ type: "text", text: "Edited after Run" }],
      },
    });

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    await setSharedComposerText(editor, trigger);
    expect(await screen.findByRole("option", { name: "Mac Verification", exact: true })).toBeTruthy();
    await setSharedComposerText(editor, "");
    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions for Original queued turn" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit Original queued turn" }));
    await waitFor(() => expect(editor.textContent).toBe("Original queued turn"));
    act(() => editor.focus());
    await setSharedComposerText(editor, `Edited after Run ${trigger}`);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(screen.queryByText("Mac verification will run after this message.")).toBeNull();
    expect(editor.textContent).toBe(`Edited after Run ${trigger}`);
    await setSharedComposerText(editor, "Edited after Run");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(routeClient.updateQueuedTurn).toHaveBeenCalledWith(
      snapshot.chat.id,
      queuedTurn.id,
      expect.objectContaining({ parts: [{ type: "text", text: "Edited after Run" }] }),
    ));
    expect(routeClient.admitTurn).not.toHaveBeenCalled();
    expect(ipc.mock.calls.some(([channel]) => channel === "chat:electron-preview-run")).toBe(false);
  });

  it("leaves queued-edit mode when a failed save reloads a Queue that no longer contains the turn", async () => {
    const queuedTurn = {
      id: "qturn_workspace_removed_during_edit",
      chatId: snapshot.chat.id,
      clientRequestId: "req_qturn_workspace_removed_during_edit",
      position: 1,
      parts: [{ type: "text" as const, text: "Original queued turn" }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" },
      createdAt: "2026-08-31T02:00:00.000Z",
      updatedAt: "2026-08-31T02:00:00.000Z",
    };
    const routeClient = client();
    vi.mocked(routeClient.getDetail)
      .mockResolvedValueOnce({
        record,
        messages: snapshot.messages,
        turns: snapshot.turns,
        runs: snapshot.runs,
        activities: snapshot.activities,
        queuedTurns: [queuedTurn],
      })
      .mockResolvedValue({
        record,
        messages: snapshot.messages,
        turns: snapshot.turns,
        runs: snapshot.runs,
        activities: snapshot.activities,
        queuedTurns: [],
      });
    vi.mocked(routeClient.updateQueuedTurn).mockRejectedValue(new Error("QueueRevisionConflict"));

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions for Original queued turn" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit Original queued turn" }));
    await setSharedComposerText(editor, "Keep this text as a normal draft");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.queryByRole("region", { name: "Queued turns" })).toBeNull());
    await waitFor(() => expect(
      screen.getByRole("textbox", { name: "Reply to chat" }).getAttribute("aria-placeholder"),
    ).toBe("Reply to chat…"));
    const reloadedEditor = screen.getByRole("textbox", { name: "Reply to chat" });
    expect(reloadedEditor.textContent).toContain("Keep this text as a normal draft");
  });

  it("leaves queued-edit mode when the user starts a new Chat", async () => {
    const queuedTurn = {
      id: "qturn_workspace_edit_then_new",
      chatId: snapshot.chat.id,
      clientRequestId: "req_qturn_workspace_edit_then_new",
      position: 1,
      parts: [{ type: "text" as const, text: "Edit before new Chat" }],
      selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      executionRoot: { kind: "project" as const, projectId: "matrix-os" },
      createdAt: "2026-08-31T02:00:00.000Z",
      updatedAt: "2026-08-31T02:00:00.000Z",
    };
    const routeClient = client();
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
      queuedTurns: [queuedTurn],
    });

    render(
      <CanonicalChatWorkspace
        client={routeClient}
        projectId={null}
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={providerCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions for Edit before new Chat" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit Edit before new Chat" }));
    expect(editor.getAttribute("aria-placeholder")).toBe("Edit queued message…");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));

    const newChatEditor = await screen.findByRole("textbox", { name: "Start a chat" });
    expect(newChatEditor.getAttribute("aria-placeholder")).toBe("How can I help you today?");
  });
  it("uses the file capability to attach, preview, retry, remove, and submit multiple files", async () => {
    const instanceId = "openclaw_file_capable";
    const fileCatalog: CanonicalProviderCatalog = {
      ...providerCatalog,
      drivers: [{
        ...providerCatalog.drivers[0]!,
        kind: "openclaw",
        displayName: "OpenClaw",
        capabilityClass: "system_agent",
      }],
      instances: [{
        ...providerCatalog.instances[0]!,
        id: instanceId,
        driverKind: "openclaw",
        displayName: "OpenClaw",
        supports: { ...providerCatalog.instances[0]!.supports, attachments: ["file"] },
        defaultSelection: { instanceId, model: providerCatalog.instances[0]!.models[0]!.id },
      }],
    };
    const fileRecord = {
      ...record,
      chat: {
        ...record.chat,
        currentSelection: { instanceId, model: providerCatalog.instances[0]!.models[0]!.id },
      },
      providerBinding: {
        ...record.providerBinding,
        driverKind: "openclaw" as const,
        instanceId,
      },
    };
    let retryFailed = false;
    const api = {
      baseUrl: "https://matrix.test",
      get: vi.fn(),
      getText: vi.fn(),
      getBlob: vi.fn(),
      post: vi.fn(),
      postBytes: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      putBytes: vi.fn(async (url: string, file: File) => {
        if (file.name === "retry.txt" && !retryFailed) {
          retryFailed = true;
          throw new Error("temporary upload failure");
        }
        return {
          ok: true,
          path: decodeURIComponent(url.split("path=")[1] ?? ""),
          size: file.size,
        };
      }),
      delete: vi.fn(),
      putText: vi.fn(),
    } as never;
    const routeClient = client();
    vi.mocked(routeClient.list).mockResolvedValue({ items: [fileRecord] });
    vi.mocked(routeClient.getDetail).mockResolvedValue({
      record: fileRecord,
      messages: snapshot.messages,
      turns: snapshot.turns,
      runs: snapshot.runs,
      activities: snapshot.activities,
    });
    vi.mocked(routeClient.admitTurn).mockResolvedValue({
      record: fileRecord,
      message: { ...snapshot.messages[0]!, id: "msg_attachment", turnId: "turn_attachment" },
      turn: {
        ...snapshot.turns[0]!,
        id: "turn_attachment",
        inputMessageId: "msg_attachment",
        clientRequestId: "req_attachment",
      },
      run: { ...snapshot.runs[0]!, id: "run_attachment", turnId: "turn_attachment" },
      admission: "accepted",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    render(
      <CanonicalChatWorkspace
        api={api}
        client={routeClient}
        projectId="matrix-os"
        projectLabel="Matrix OS"
        initialChatId={snapshot.chat.id}
        initialView="conversation"
        active
        catalog={fileCatalog}
      />,
    );

    const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
    const input = screen.getByLabelText("Choose files") as HTMLInputElement;
    const inputClick = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(inputClick).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);
    const contextButton = screen.getByRole("button", { name: "Project Matrix OS" });
    expect(contextButton).toBeTruthy();
    expect(contextButton.querySelector('[data-slot="attachment-paperclip-icon"]')).toBeNull();

    const keep = new File(["keep"], "keep.txt", { type: "text/plain" });
    const remove = new File(["remove"], "remove.txt", { type: "text/plain" });
    const retry = new File(["retry"], "retry.txt", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [keep, remove, retry] } });

    expect(screen.getByRole("group", { name: "Attachments" })).toBeTruthy();
    expect(screen.getByText("keep.txt")).toBeTruthy();
    expect(screen.getByText("remove.txt")).toBeTruthy();
    expect(screen.getByText("retry.txt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove remove.txt" }));
    expect(screen.queryByText("remove.txt")).toBeNull();

    await setSharedComposerText(editor, "Inspect these files");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const retryButton = await screen.findByRole("button", { name: "Retry retry.txt" });
    expect(routeClient.admitTurn).not.toHaveBeenCalled();

    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry retry.txt" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(routeClient.admitTurn).toHaveBeenCalledOnce());
    const request = vi.mocked(routeClient.admitTurn).mock.calls[0]![1];
    expect(request.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: "Inspect these files" }),
      expect.objectContaining({ type: "attachment_reference", kind: "file", label: "keep.txt" }),
      expect.objectContaining({ type: "attachment_reference", kind: "file", label: "retry.txt" }),
    ]));
    expect(request.parts).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "remove.txt" }),
      expect.objectContaining({ type: "resource_reference" }),
    ]));
    warn.mockRestore();
  });

});
