// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState";
import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";
import { ManagedTerminalChatInput } from "../../shell/src/components/chat/ManagedTerminalChatInput";
import { useChatComposerDraft } from "../../shell/src/components/chat/useChatComposerDraft";
import { managedTerminalChatTurn } from "../../shell/src/hooks/managed-terminal-chat-turn";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));

const workspaceId = "tws_6d6774" + "a".repeat(26);
const source = { chatId: "chat_preview", projectId: "matrix-os", worktreeId: "wt_00000000000a" };
const tabId = "tt_" + "1".repeat(32);
const revision = "a".repeat(64);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Harness({ submit }: { submit: ReturnType<typeof vi.fn> }) {
  const composer = useChatComposerDraft(source.chatId, "owner");
  return <ManagedTerminalChatInput composer={composer} scope={source.chatId} managedTerminalScope={source}
    isCurrentAuthority={() => true} matrixGatewayUrl="/vm/source" permissionMode="full_access" connected busy={false}
    attachmentsEnabled={false} onSubmit={submit} />;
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

it.each([false, true])("keeps the worktree from discovery through the Web Chat terminal admission (legacy: %s)", async legacy => {
  const previous = worktreeDiscovery();
  const { chat, projectId } = previous.record;
  const chatId = chat.id;
  const expectedRoot = { kind: "worktree", projectId, worktreeId: source.worktreeId };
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
      const suffix = `web_${requestRoots.length}`;
      const seq = detail.record.chat.messageCount + 1;
      const message = { ...detail.messages[0]!, id: `msg_${suffix}`, seq, turnId: `cturn_${suffix}`, parts: input.parts };
      const turn = { ...detail.turns[0]!, id: message.turnId, inputMessageId: message.id,
        baseMessageSeq: seq - 1, clientRequestId: input.clientRequestId };
      const run = { ...detail.runs[0]!, id: `run_${suffix}`, turnId: turn.id,
        executionRoot: input.executionRoot ?? { kind: "project", projectId } };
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
  expect(result.current.chatFileScope).toEqual({ kind: "project", projectId, worktreeId: source.worktreeId });
  expect(result.current.terminalControlWorktreeId).toBe(source.worktreeId);
  await act(async () => {
    expect(await result.current.submitMessage("Run the tests", undefined, {
      ...selection, permissionMode: "full_access", managedTerminalControl: { ...source, chatId, target },
    })).toBe(true);
  });
  expect(requestRoots).toEqual([expectedRoot, expectedRoot]);
  expect(detail.messages.at(-1)?.parts).toContainEqual({ type: "resource_reference", resource: target });
  expect(result.current.sessionId).toBe(chatId);
});
