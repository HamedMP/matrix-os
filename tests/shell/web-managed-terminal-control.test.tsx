// @vitest-environment jsdom
import React from "react";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState";
import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";
import { ManagedTerminalChatInput } from "../../shell/src/components/chat/ManagedTerminalChatInput";
import { useChatComposerDraft } from "../../shell/src/components/chat/useChatComposerDraft";
import { projectCanonicalTranscript } from "../../shell/src/lib/canonical-chat-terminal-notices";
import { managedTerminalChatTurn } from "../../shell/src/hooks/managed-terminal-chat-turn";
import type { CanonicalChatDetailResponse, CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";
import { wrapExternalContent } from "@matrix-os/kernel/security/external-content";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));

const workspaceId = "tws_6d6774" + "a".repeat(26);
const source = { chatId: "chat_preview", projectId: "matrix-os", worktreeId: "wt_00000000000a" };
const tabId = "tt_" + "1".repeat(32);
const revision = "a".repeat(64);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Harness({ submit, attachments = false, ...props }: {
  submit: ReturnType<typeof vi.fn>; attachments?: boolean;
  terminalDiscovery?: Parameters<typeof ManagedTerminalChatInput>[0]["terminalDiscovery"];
  draftRequest?: Parameters<typeof ManagedTerminalChatInput>[0]["draftRequest"];
}) {
  const composer = useChatComposerDraft(source.chatId, "owner");
  return <ManagedTerminalChatInput {...props} composer={composer} scope={source.chatId} managedTerminalScope={source}
    isCurrentAuthority={() => true} matrixGatewayUrl="/vm/source" permissionMode="full_access" connected busy={false}
    attachmentsEnabled={attachments} onSubmit={submit} />;
}

it("uses the authenticated Web Chat slash action to select a managed Computer without contacting a linked desktop", async () => {
  const request = vi.fn(async (path: string) => {
    if (path === "/vm/source/api/terminal/herdr/managed") {
      return Response.json({ computers: [{ machineId: "dest", name: "Build Preview", runtimeSlot: "pr-57", workspaceId }], partial: false });
    }
    if (path === "/vm/source/api/terminal/herdr/managed?machine=dest") {
      return Response.json({ available: true, status: "ready", sessions: [{ id: "t1", title: "Tests", tabId, revision, status: "idle" }] });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "/terminal-control" } });
  fireEvent.click(await screen.findByRole("option", { name: /\/terminal-control/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tests (t1)" }));
  expect(submit).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/vm/source/api/terminal/herdr/managed", "/vm/source/api/terminal/herdr/managed?machine=dest",
  ]);
  fireEvent.change(editor, { target: { value: "Run the tests" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith("Run the tests", undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } },
  }));
});

function terminalInventory(path: string) {
  const firstTab = { id: "t1", title: "Tests", tabId, revision, status: "idle" };
  const secondTab = { ...firstTab, id: "t2", title: "Build", tabId: "tt_" + "2".repeat(32) };
  if (path === "/vm/source/api/terminal/herdr/managed") {
    return Response.json({ computers: [{ machineId: "dest", name: "Build Preview", runtimeSlot: "pr-57", workspaceId }], partial: false });
  }
  if (path === "/vm/source/api/terminal/herdr/managed?machine=dest") {
    return Response.json({ available: true, status: "ready", sessions: [firstTab, secondTab] });
  }
}

it("requires a fresh managed destination after rejection before the draft was shown", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn<Parameters<typeof ManagedTerminalChatInput>[0]["onSubmit"]>()
    .mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<Harness submit={submit} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "/terminal-control" } });
  fireEvent.click(await screen.findByRole("option", { name: /\/terminal-control/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tests (t1)" }));
  fireEvent.change(editor, { target: { value: "Run these checks" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(editor).toHaveProperty("value", "Run these checks");
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(submit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Choose terminal" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build (t2)" }));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenLastCalledWith("Run these checks", undefined, expect.objectContaining({
    managedTerminalControl: expect.objectContaining({
      ...source, target: expect.objectContaining({ id: workspaceId + ":tt_" + "2".repeat(32), revision }),
    }),
  }));
});

async function startManagedAttachmentMessage() {
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "/terminal-control" } });
  fireEvent.click(await screen.findByRole("option", { name: /\/terminal-control/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tests (t1)" }));
  fireEvent.change(editor, { target: { value: "Run these checks" } });
  fireEvent.change(screen.getByLabelText("Attach files", { selector: "input" }), {
    target: { files: [new File(["test instructions"], "instructions.txt", { type: "text/plain" })] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  return editor;
}

it("does not restore or replay a terminal message with ambiguous admission", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn<Parameters<typeof ManagedTerminalChatInput>[0]["onSubmit"]>((_text, _files, options) => {
    options?.onPrepared?.(options);
    options?.onShown?.();
    options?.onAdmissionUnconfirmed?.();
    return Promise.resolve(false);
  });
  render(<Harness submit={submit} attachments />);
  await startManagedAttachmentMessage();
  await screen.findByText("Send status unconfirmed: Run these checks");
  expect(screen.queryByRole("button", { name: "Restore draft" })).toBeNull();
  expect(screen.getByRole("button", { name: "Retry message" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(submit).toHaveBeenCalledTimes(1);
});

it.each([false, true])("restores a rejected terminal draft and attaches it once in the same Chat and worktree (replaced file=%s)", async replaced => {
  vi.stubGlobal("crypto", webcrypto);
  const base = worktreeDiscovery();
  const { chat, projectId } = base.record;
  const chatId = chat.id;
  const scope = { ...source, chatId };
  const transfers: Array<{ method?: string; path: string }> = [];
  const requests: CanonicalCreateChatTurnRequest[] = [];
  let detail = base;
  stubLegacyChatFetch(async (path: string, init?: RequestInit) => {
    const inventory = terminalInventory(path);
    if (inventory) return inventory;
    if (path.includes("/events?")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (path.includes("/api/chats?")) return Response.json({ items: [detail.record] });
    if (path.includes("/api/files/blob?")) {
      const filePath = new URL(path, "https://fixture.invalid").searchParams.get("path")!;
      transfers.push({ method: init?.method, path: filePath });
      return Response.json({ ok: true, path: filePath, size: 17, deleted: true });
    }
    if (path.includes(`/api/chats/${chatId}/turns?`) && init?.method === "POST") {
      const input: CanonicalCreateChatTurnRequest = JSON.parse(String(init.body));
      requests.push(input);
      if (requests.length === 1) return Response.json({ error: { code: "conflict" } }, { status: 409 });
      const seq = detail.record.chat.messageCount + 1;
      const message = { ...detail.messages[0]!, id: "msg_recovered", seq, turnId: "cturn_recovered", parts: input.parts };
      const turn = { ...detail.turns[0]!, id: message.turnId, inputMessageId: message.id, baseMessageSeq: seq - 1,
        clientRequestId: input.clientRequestId };
      const run = { ...detail.runs[0]!, id: "run_recovered", turnId: turn.id, executionRoot: input.executionRoot };
      const record = { ...detail.record, chat: { ...detail.record.chat, revision: detail.record.chat.revision + 1, messageCount: seq } };
      detail = { ...detail, record, messages: [...detail.messages, message], turns: [...detail.turns, turn], runs: [...detail.runs, run] };
      return Response.json({ record, message, turn, run, admission: "accepted" });
    }
    if (path.includes(`/api/chats/${chatId}?`)) return Response.json(detail);
    throw new Error("Unexpected managed terminal recovery fixture request");
  });
  function RecoveryHarness() {
    const state = useCanonicalChatState();
    const composer = useChatComposerDraft(chatId, "owner");
    return <ManagedTerminalChatInput composer={composer} scope={state.sessionId ?? ""}
      managedTerminalScope={state.terminalControlWorktreeId ? scope : undefined} isCurrentAuthority={() => true}
      matrixGatewayUrl="/vm/source" permissionMode="full_access" connected busy={false} attachmentsEnabled
      onSubmit={(text, files, options) => {
        if (!options) return Promise.resolve(false);
        const { onPrepared, onShown, onAdmissionUnconfirmed, onAccepted, retrySubmission, ...fields } = options;
        const submission = retrySubmission ?? { ...fields, instanceId: "codex_fixture", model: "gpt-5.6-sol", interactionMode: "default" };
        onPrepared?.(submission);
        return state.submitMessage(text, files, { ...submission, onShown, onAdmissionUnconfirmed, onAccepted });
      }} />;
  }
  render(<RecoveryHarness />);
  const editor = await startManagedAttachmentMessage();

  const restore = await screen.findByRole("button", { name: "Restore draft" });
  expect(transfers.map(transfer => transfer.method)).toEqual(["PUT", "DELETE"]);
  expect(transfers[1]?.path).toBe(transfers[0]?.path);
  fireEvent.change(editor, { target: { value: "Keep my newer draft" } });
  expect(restore).toHaveProperty("disabled", true);
  fireEvent.change(editor, { target: { value: "" } });
  fireEvent.click(restore);
  expect(editor).toHaveProperty("value", "Run these checks");
  expect(screen.getByText("instructions.txt")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(requests).toHaveLength(1);
  expect(transfers).toHaveLength(2);
  if (replaced) {
    fireEvent.click(screen.getByRole("button", { name: "Remove instructions.txt" }));
    fireEvent.change(screen.getByLabelText("Attach files", { selector: "input" }), {
      target: { files: [new File(["test instructions"], "instructions.txt", { type: "text/plain" })] },
    });
  }
  fireEvent.click(screen.getByRole("button", { name: "Choose terminal" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build (t2)" }));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  await waitFor(() => expect(requests).toHaveLength(2));
  expect(transfers.map(transfer => transfer.method)).toEqual(["PUT", "DELETE", "PUT"]);
  expect(transfers[2]?.path === transfers[0]?.path).toBe(!replaced);
  expect(requests[0]?.clientRequestId).not.toBe(requests[1]?.clientRequestId);
  const worktreeRoot = { kind: "worktree", projectId, worktreeId: scope.worktreeId };
  expect(requests.map(request => request.executionRoot)).toEqual([worktreeRoot, worktreeRoot]);
  expect(requests[1]?.parts).toEqual([
    { type: "text", text: "Run these checks" },
    { type: "invocation_reference", invocation: { kind: "command", descriptorId: "terminal-control", invocation: "/terminal-control" } },
    { type: "resource_reference", resource: { kind: "terminal_session", id: workspaceId + ":tt_" + "2".repeat(32), label: "Build", revision } },
    expect.objectContaining({ type: "attachment_reference", label: "instructions.txt", ownerReference: transfers[2]!.path }),
  ]);
  expect(detail.record.chat.id).toBe(chatId);
});

it("pins the actual Web Chat worktree and fences busy, shared, and stale submissions", () => {
  const { snapshot } = createCanonicalChatFixture("completed");
  const detail: CanonicalChatDetailResponse = {
    record: { chat: snapshot.chat, projectId: source.projectId },
    messages: snapshot.messages, turns: snapshot.turns, activities: snapshot.activities,
    runs: [{ ...snapshot.runs[0]!, executionRoot: { kind: "worktree", projectId: source.projectId, worktreeId: source.worktreeId } }],
  };
  const chatId = snapshot.chat.id;
  const target = { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } as const;
  const options = { interactionMode: "default", permissionMode: "full_access", managedTerminalControl: { ...source, chatId, target } };
  expect(managedTerminalChatTurn(options, detail, chatId)).toEqual({
    executionRoot: { kind: "worktree", projectId: source.projectId, worktreeId: source.worktreeId },
    parts: [
      { type: "invocation_reference", invocation: { kind: "command", descriptorId: "terminal-control", invocation: "/terminal-control" } },
      { type: "resource_reference", resource: target },
    ],
  });
  expect(managedTerminalChatTurn(options, detail, "another_chat")).toBeNull();
  expect(managedTerminalChatTurn({ ...options, permissionMode: "supervised" }, detail, chatId)).toBeNull();
  expect(managedTerminalChatTurn(options, { ...detail, runs: snapshot.runs }, chatId)).toBeNull();
  const busy = { ...detail, record: { ...detail.record,
    activeRun: { runId: snapshot.runs[0]!.id, turnId: snapshot.runs[0]!.turnId, status: "running" as const } } };
  expect(managedTerminalChatTurn(options, busy, chatId)).toBeNull();
  const shared = { ...detail, record: { ...detail.record, chat: { ...detail.record.chat,
    collaboration: { mode: "shared" as const, membership: { role: "owner" as const, memberCount: 2 } } } } };
  expect(managedTerminalChatTurn(options, shared, chatId)).toBeNull();
});

function worktreeDiscovery() {
  const { snapshot } = createCanonicalChatFixture("completed");
  const { project: _project, providerBinding: _binding, activeRun: _active, ...chat } = snapshot.chat;
  const originalRun = { ...snapshot.runs[0]!, executionRoot: {
    kind: "worktree" as const, projectId: source.projectId, worktreeId: source.worktreeId,
  } };
  const turn = { ...snapshot.turns[0]!, id: "cturn_discovery", inputMessageId: "msg_discovery" };
  const discoveryRun = { ...originalRun, id: "run_discovery", turnId: turn.id,
    executionRoot: { kind: "project" as const, projectId: source.projectId },
  };
  const activity = {
    chatId: chat.id, runId: discoveryRun.id, occurredAt: originalRun.updatedAt,
    type: "tool.progress" as const, label: "Use matrix-terminal.terminal_discover",
    status: "completed" as const, toolCallId: "tool_discovery", id: "evt_discovery_done",
  };
  return {
    record: { chat, projectId: source.projectId },
    messages: snapshot.messages, turns: [...snapshot.turns, turn], runs: [originalRun, discoveryRun], activities: [
      { chatId: chat.id, runId: discoveryRun.id, occurredAt: originalRun.updatedAt,
        type: "run.status", status: "running", sequence: 1, id: "evt_discovery_run_started" },
      { ...activity, status: "running" as const, sequence: 2, id: "evt_discovery_started" },
      { ...activity, sequence: 3 },
      { chatId: chat.id, runId: discoveryRun.id, occurredAt: originalRun.updatedAt,
        type: "run.status", status: "completed", sequence: 4, id: "evt_discovery_run_finished" },
    ],
  } satisfies CanonicalChatDetailResponse;
}

it("allows Terminal Control from a worktree after a legacy discovery run used the project root", () => {
  const detail = worktreeDiscovery();
  const { id: chatId } = detail.record.chat;
  const target = { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } as const;
  const options = { interactionMode: "default", permissionMode: "full_access", managedTerminalControl: { ...source, chatId, target } };
  const expectedRoot = { kind: "worktree", projectId: source.projectId, worktreeId: source.worktreeId };
  expect(managedTerminalChatTurn(options, detail, chatId)?.executionRoot).toEqual(expectedRoot);
  expect(managedTerminalChatTurn(options, { ...detail, activities: [] }, chatId)).toBeNull();
  const inspected = detail.activities.map(activity => activity.type === "tool.progress"
    ? { ...activity, label: "Use matrix-terminal.terminal_inspect" } : activity);
  expect(managedTerminalChatTurn(options, { ...detail, activities: inspected }, chatId)?.executionRoot).toEqual(expectedRoot);
  const discoveryTool = detail.activities.find(activity => activity.type === "tool.progress")!;
  const addBeforeCompletion = (extra: typeof discoveryTool) => [
    ...detail.activities.slice(0, -1), { ...extra, sequence: detail.activities.length },
    { ...detail.activities.at(-1)!, sequence: detail.activities.length + 1 },
  ];
  const otherTool = { ...discoveryTool, id: "evt_command", label: "Run command" };
  expect(managedTerminalChatTurn(options, { ...detail, activities: addBeforeCompletion(otherTool) }, chatId)).toBeNull();
  const incompleteTool = { ...discoveryTool, id: "evt_incomplete", toolCallId: "tool_incomplete" };
  expect(managedTerminalChatTurn(options, { ...detail, activities: addBeforeCompletion(incompleteTool) }, chatId)).toBeNull();
  expect(managedTerminalChatTurn(options, { ...detail, record: { ...detail.record, projectId: "other" } }, chatId)).toBeNull();
  expect(managedTerminalChatTurn(options, { ...detail, activities: detail.activities.slice(1) }, chatId)).toBeNull();
  const sequenceGap = detail.activities.map(activity => activity.sequence === 1 ? activity : {
    ...activity, sequence: activity.sequence! + 1,
  });
  expect(managedTerminalChatTurn(options, { ...detail, activities: sequenceGap }, chatId)).toBeNull();
  const discovery = detail.runs[1]!;
  const activeRun = { runId: discovery.id, turnId: discovery.turnId, status: "running" as const };
  expect(managedTerminalChatTurn(options, { ...detail, record: { ...detail.record, activeRun } }, chatId)).toBeNull();
});

it.each([
  { legacy: false, deletedDefault: false },
  { legacy: true, deletedDefault: false },
  { legacy: false, deletedDefault: true },
])("uses the Gateway default for discovery and a strict root for a selected terminal (legacy: $legacy, deleted: $deletedDefault)", async ({ legacy, deletedDefault }) => {
  const previous = worktreeDiscovery();
  const { chat, projectId } = previous.record;
  const chatId = chat.id;
  const expectedRoot = { kind: "worktree" as const, projectId, worktreeId: source.worktreeId };
  const projectRoot = { kind: "project" as const, projectId };
  const target = { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } as const;
  const requestRoots: Array<CanonicalChatDetailResponse["runs"][number]["executionRoot"]> = [];
  let detail: CanonicalChatDetailResponse = legacy ? previous : {
    ...previous, runs: previous.runs.slice(0, 1), activities: [], turns: previous.turns.slice(0, 1),
  };
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/events?")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (url.includes("/api/chats?")) return Response.json({ items: [detail.record] });
    if (url.includes(`/api/chats/${chatId}/turns?`) && init?.method === "POST") {
      const input = JSON.parse(String(init.body));
      requestRoots.push(input.executionRoot);
      if (deletedDefault && input.executionRoot?.kind === "worktree") {
        return Response.json({ error: { code: "project_unavailable", message: "The Project workspace is unavailable." } }, { status: 503 });
      }
      const suffix = `web_${requestRoots.length}`;
      const seq = detail.record.chat.messageCount + 1;
      const message = { ...detail.messages[0]!, id: `msg_${suffix}`, seq, turnId: `cturn_${suffix}`, parts: input.parts };
      const turn = { ...detail.turns[0]!, id: message.turnId, inputMessageId: message.id,
        baseMessageSeq: seq - 1, clientRequestId: input.clientRequestId };
      const run = { ...detail.runs[0]!, id: `run_${suffix}`, turnId: turn.id,
        executionRoot: input.executionRoot ?? (deletedDefault ? projectRoot : expectedRoot) };
      const record = { ...detail.record, chat: { ...detail.record.chat, revision: detail.record.chat.revision + 1, messageCount: seq } };
      detail = { ...detail, record, messages: [...detail.messages, message], turns: [...detail.turns, turn], runs: [...detail.runs, run] };
      return Response.json({ record, message, turn, run, admission: "accepted" });
    }
    if (url.includes(`/api/chats/${chatId}?`)) return Response.json(detail);
    throw new Error("Unexpected worktree Chat fixture request");
  });
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.sessionId).toBe(chatId));
  expect(result.current.chatFileScope).toEqual(legacy ? { kind: "project", projectId } : {
    kind: "project", projectId, worktreeId: source.worktreeId,
  });
  expect(result.current.terminalControlWorktreeId).toBe(source.worktreeId);

  const selection = { instanceId: "codex_fixture", model: "gpt-5.6-sol", interactionMode: "default" };
  await act(async () => {
    expect(await result.current.submitMessage("List online computers", undefined, { ...selection, permissionMode: "supervised" })).toBe(true);
  });
  if (deletedDefault) {
    expect(result.current.chatFileScope).toEqual(projectRoot);
    expect(result.current.terminalControlWorktreeId).toBeUndefined();
    expect(requestRoots).toEqual([undefined]);
    return;
  }

  expect(result.current.chatFileScope).toEqual({ kind: "project", projectId, worktreeId: source.worktreeId });
  expect(result.current.terminalControlWorktreeId).toBe(source.worktreeId);
  await act(async () => {
    expect(await result.current.submitMessage("Run the tests", undefined, {
      ...selection, permissionMode: "full_access", managedTerminalControl: { ...source, chatId, target },
    })).toBe(true);
  });
  expect(requestRoots).toEqual([undefined, expectedRoot]);
  expect(detail.messages.at(-1)?.parts).toContainEqual({ type: "resource_reference", resource: target });
  expect(result.current.sessionId).toBe(chatId);
});


function completedDiscoveryDetail(): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = { ...snapshot.runs[0]!, executionRoot: { kind: "worktree" as const, projectId: source.projectId, worktreeId: source.worktreeId } };
  const envelope = { chatId: snapshot.chat.id, runId: run.id, occurredAt: run.updatedAt };
  const progress = { type: "tool.progress" as const, label: "Use matrix-terminal.terminal_discover", toolCallId: "tool_discover" };
  const detail: CanonicalChatDetailResponse = {
    record: { chat: snapshot.chat, projectId: source.projectId },
    messages: [...snapshot.messages, {
      ...snapshot.messages[0]!, id: "msg_discovered_terminals", runId: run.id, turnId: run.turnId,
      seq: snapshot.chat.messageCount + 1, role: "assistant", state: "committed",
      parts: [{ type: "text", text: "1. Tests at `matrix:dest/t1`\n2. Build at `matrix:dest/t2`" }],
    }],
    runs: [run], turns: snapshot.turns,
    activities: [
      { ...envelope, id: "activity_started", sequence: 1, type: "run.status", status: "running" },
      { ...envelope, ...progress, id: "activity_discovery", sequence: 2, status: "running" },
      { ...envelope, id: "activity_results", sequence: 3, type: "tool.output", toolCallId: progress.toolCallId,
        truncated: false, text: wrapExternalContent(JSON.stringify({
          machine: "matrix:dest", name: "Build Preview", status: "online", total: 2, nextOffset: null,
          terminals: [
            { address: "matrix:dest/t1", title: "Tests", status: "idle", revision },
            { address: "matrix:dest/t2", title: "Build", status: "idle", revision },
          ],
        }), { source: "terminal" }) },
      { ...envelope, ...progress, id: "activity_found", sequence: 4, status: "completed" },
      { ...envelope, id: "activity_completed", sequence: 5, type: "run.status", status: "completed" },
    ],
  };
  return detail;
}

it("blocks a stale number in Web Chat until the owner explicitly selects the replacement", async () => {
  const detail = completedDiscoveryDetail();
  const run = detail.runs[0]!;
  const progress = {
    chatId: run.chatId, runId: run.id, occurredAt: run.updatedAt, toolCallId: "tool_recommend",
  };
  const label = "Use matrix-terminal.terminal_recommend";
  const recommendation = { address: "matrix:dest/t1", title: "Tests", revision: "e".repeat(64) };
  detail.activities.splice(1, 0,
    { ...progress, label, type: "tool.progress", id: "activity_rec_start", status: "running" },
    { ...progress, type: "tool.output", id: "activity_rec_result", truncated: false,
      text: wrapExternalContent(JSON.stringify({ recommendation }), { source: "terminal" }) },
    { ...progress, label, type: "tool.progress", id: "activity_rec_end", status: "completed" },
  );
  detail.activities.forEach((activity, index) => { activity.sequence = index + 1; });
  const page = projectCanonicalTranscript(detail).findLast(message => message.role === "assistant")?.terminalDiscovery;
  const request = vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", request);
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={page} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "Use #1 and run its tests" } });
  await screen.findByText(/Terminal selection could not be verified/);
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(request).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();

  const text = "Use matrix:dest/t1 and run its tests";
  fireEvent.change(editor, { target: { value: text } });
  await screen.findByText(/Terminal control for this message/);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(text, undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } },
  }));
});

it.each(["用第 2 个，跑测试", "Use matrix:dest/t2 and run tests"])(
  "sends only the confirmed process from the completed Web Chat discovery (%s)", async text => {
  const detail = completedDiscoveryDetail();
  const terminalDiscovery = projectCanonicalTranscript(detail).findLast(message => message.role === "assistant")?.terminalDiscovery;
  expect(terminalDiscovery?.choices).toEqual([
    expect.objectContaining({ address: "matrix:dest/t1", revision }),
    expect.objectContaining({ address: "matrix:dest/t2", revision }),
  ]);
  const fetchFn = vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchFn);
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={terminalDiscovery} />);
  expect(screen.queryByRole("region", { name: "Terminal results" })).toBeNull();
  expect(fetchFn).not.toHaveBeenCalled();
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: text } });
  await screen.findByText(/Terminal control for this message/);
  expect(screen.queryByRole("textbox", { name: "Find terminal" })).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith(text, undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":tt_" + "2".repeat(32), revision, label: "Build" } },
  }));
});


it("clears a numbered selection when the discovery page changes, even for the same address", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  const terminalDiscovery = { id: "page_a", choices: [{ address: "matrix:dest/t1", title: "Tests", revision }], numberedAddresses: ["matrix:dest/t1"] };
  const view = render(<Harness submit={submit} terminalDiscovery={terminalDiscovery} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "Use #1" } });
  await screen.findByText(/Terminal control for this message/);
  view.rerender(<Harness submit={submit} terminalDiscovery={{ ...terminalDiscovery, id: "page_b" }} />);
  expect(screen.queryByText(/Terminal control for this message/)).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  await waitFor(() => expect(screen.getByText(/could not be verified/)).toBeTruthy());
  expect(submit).not.toHaveBeenCalled();
});

it.each([
  ["Use #1", undefined],
  ["Use matrix:dest/t1 and run the checkout lease test", undefined],
  ["Use #1", "e".repeat(64)],
  ["Use matrix:dest/t1 and run the checkout lease test", "e".repeat(64)],
])("blocks a directed terminal reply unless discovery proved the live process (%s, %s)", async (text, discoveredRevision) => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={{ id: "page_a", choices: [{
    address: "matrix:dest/t1", title: "Tests", revision: discoveredRevision,
  }], numberedAddresses: ["matrix:dest/t1"] }} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: text } });
  await screen.findByText("Terminal selection could not be verified. Ask Chat to list terminals again.");
  expect(screen.queryByRole("button", { name: "Use Tests (Build Preview/t1)" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(submit).not.toHaveBeenCalled();
});

it("declines a numbered terminal when live inventory reports a different title at its address", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={{ id: "page_a", choices: [{ address: "matrix:dest/t1", title: "Previous terminal", revision }], numberedAddresses: ["matrix:dest/t1"] }} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "1" } });
  await screen.findByText("Terminal selection could not be verified. Ask Chat to list terminals again.");
  expect(screen.queryByRole("button", { name: "Use Tests (Build Preview/t1)" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(submit).not.toHaveBeenCalled();
});

it.each([
  "Use matrix:obsolete/t1 and run the checkout lease test",
  "Use #2 or #1 to run the checkout lease test",
  "Use the recommended terminal and run the checkout lease test",
])("keeps a missing or ambiguous directed terminal task from falling through to ordinary Chat (%s)", async text => {
  const fetchFn = vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchFn);
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={{ id: "current", choices: [
    { address: "matrix:dest/t1", title: "Tests" }, { address: "matrix:dest/t2", title: "Build" },
  ], numberedAddresses: ["matrix:dest/t1", "matrix:dest/t2"] }} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: text } });
  await screen.findByText("Terminal selection could not be verified. Ask Chat to list terminals again.");
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).not.toHaveBeenCalled();
  expect(fetchFn).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: "Please list terminals again" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith("Please list terminals again", undefined, expect.not.objectContaining({
    managedTerminalControl: expect.anything(),
  }));
});


it("rejects a replaced recommended session and verifies a fresh explicit reply", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  const recommendation = { address: "matrix:dest/t2", title: "Build", revision };
  const view = render(<Harness submit={submit} terminalDiscovery={{
    id: "stale_recommendation", choices: [], recommendation: { ...recommendation, revision: "e".repeat(64) },
  }} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "Use the recommended terminal and run tests" } });
  await screen.findByText(/could not be verified/);
  expect(screen.queryByRole("button", { name: "Use Build (Build Preview/t2)" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  expect(submit).not.toHaveBeenCalled();
  view.rerender(<Harness submit={submit} terminalDiscovery={{
    id: "live_recommendation", choices: [], recommendation,
  }} />);
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  const text = "用你推荐的终端跑测试";
  fireEvent.change(editor, { target: { value: text } });
  await screen.findByText(/Terminal control for this message/);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith(text, undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":tt_" + "2".repeat(32), revision, label: "Build" } },
  }));
});

it.each([false, true])("stages a Web terminal with no Chat or PTY submission until the task arrives (handoff=%s)", async handoff => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  const selection = "Use the recommended terminal";
  render(<Harness submit={submit} draftRequest={handoff ? { id: 1, text: selection } : undefined} terminalDiscovery={{ id: "choice", choices: [],
    recommendation: { address: "matrix:dest/t2", title: "Build", revision },
  }} />);
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  if (!handoff) fireEvent.change(editor, { target: { value: selection } });
  await screen.findByText(/Terminal control for this message/);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(editor).toHaveProperty("value", ""));
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText(/Terminal control for this message/)).toBeTruthy();
  const text = "Run the checkout lease test";
  fireEvent.change(editor, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith(text, undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":tt_" + "2".repeat(32), revision, label: "Build" } },
  }));
});

it.each(["attachment", "reference"])("explains why a terminal selection alone cannot send a draft with a %s", async extra => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  const selection = "Use the recommended terminal";
  render(<Harness submit={submit} attachments draftRequest={{ id: 1, text: selection,
    resources: extra === "reference" ? [{ kind: "chat", id: "chat_notes", label: "Notes" }] : [],
  }} terminalDiscovery={{ id: "choice", choices: [],
    recommendation: { address: "matrix:dest/t2", title: "Build", revision },
  }} />);
  if (extra === "attachment") fireEvent.change(screen.getByLabelText("Attach files", { selector: "input" }), {
    target: { files: [new File(["test instructions"], "instructions.txt", { type: "text/plain" })] },
  });
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  await screen.findByText(/Terminal control for this message/);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent",
    "Include the terminal task in the message before sending attachments or references.");
  expect(submit).not.toHaveBeenCalled();
  expect(editor).toHaveProperty("value", selection);
  expect(screen.getByText(extra === "attachment" ? "instructions.txt" : "Notes")).toBeTruthy();
});


it("can browse to a different Web terminal through the explicit picker", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 })));
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={{
    id: "recommendation_override", choices: [], recommendation: { address: "matrix:dest/t2", title: "Build", revision },
  }} />);
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  const editor = screen.getByRole("textbox", { name: "Message chat" });
  fireEvent.change(editor, { target: { value: "/terminal-control" } });
  fireEvent.click(await screen.findByRole("option", { name: /\/terminal-control/ }));
  await screen.findByRole("region", { name: "Choose a terminal" });
  fireEvent.click(await screen.findByRole("button", { name: "Build Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tests (t1)" }));
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: "Check the alternate terminal" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(submit).toHaveBeenCalledWith("Check the alternate terminal", undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":" + tabId, revision, label: "Tests" } },
  }));
});

it("uses a conversational confirmation and task to admit the recommended remote terminal without a picker", async () => {
  const fetchFn = vi.fn(async (path: string) => terminalInventory(path) ?? new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchFn);
  const submit = vi.fn(() => true);
  render(<Harness submit={submit} terminalDiscovery={{ id: "chat_only", choices: [],
    recommendation: { address: "matrix:dest/t2", title: "Build", revision },
  }} />);
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  expect(fetchFn).not.toHaveBeenCalled();
  const text = "Use the recommended terminal and run the checkout lease test";
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: text } });
  await screen.findByText(/Terminal control for this message/);
  expect(screen.queryByRole("button", { name: "Use Build (Build Preview/t2)" })).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(text, undefined, expect.objectContaining({
    managedTerminalControl: { ...source, target: { kind: "terminal_session", id: workspaceId + ":tt_" + "2".repeat(32), revision, label: "Build" } },
  })));
});
