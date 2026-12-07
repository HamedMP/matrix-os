// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CanonicalChatWorkspace } from "@desktop/renderer/src/features/chat/CanonicalChatWorkspace";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { canonicalChatInputParts } from "@desktop/renderer/src/features/chat/canonical-chat-submission";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { wrapExternalContent } from "@matrix-os/kernel/security/external-content";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { canonicalChatRecord as record, createCanonicalChatWorkspaceClient, providerCatalog, snapshot } from "./canonical-chat-workspace-test-utils";
import { mockSharedComposerPopoverLayout, setSharedComposerText } from "./shared-chat-composer-test-utils";

const root = { kind: "worktree", projectId: "matrix-os", worktreeId: "wt_00000000000a" } as const;
const tabId = "tt_" + "1".repeat(32);
const revision = "b".repeat(64);
let restoreLayout: () => void;
beforeEach(() => {
  restoreLayout = mockSharedComposerPopoverLayout();
  useConnection.setState({ status: "signed-in", userId: snapshot.chat.ownerScope.ownerId, runtimeSlot: "pr-55", authGeneration: 12 });
  window.operator = { invoke: vi.fn(async () => ({ available: false })), on: vi.fn(() => () => undefined) };
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); restoreLayout(); vi.unstubAllGlobals(); useConnection.setState(useConnection.getInitialState(), true); });

function workspace(mode = "full_access", variant: "private" | "shared" | "busy" | "new" = "private", linked?: string, discovery: boolean | "recommend" = false) {
  const client = createCanonicalChatWorkspaceClient();
  const run = { ...snapshot.runs[0]!, executionRoot: root, permissionMode: mode };
  const chatRecord: CanonicalChatDetailResponse["record"] = {
    ...record,
    chat: { ...record.chat, collaboration: variant === "shared" ? { mode: "shared", membership: { role: "owner", memberCount: 2 } } : { mode: "private" } },
    ...(variant === "busy" ? { activeRun: { runId: run.id, turnId: run.turnId, status: "running" } as const } : {}),
  };
  const detail: CanonicalChatDetailResponse = {
    record: chatRecord, messages: snapshot.messages, turns: snapshot.turns, runs: [run], activities: [],
  };
  if (discovery) {
    const envelope = { chatId: chatRecord.chat.id, runId: run.id, occurredAt: run.updatedAt };
    const progress = { type: "tool.progress" as const, label: discovery === "recommend"
      ? "Use matrix-terminal.terminal_recommend" : "Use matrix-terminal.terminal_discover", toolCallId: "tool_discover" };
    detail.messages = [...detail.messages, {
      ...snapshot.messages[0]!, id: "msg_discovered_terminals", runId: run.id, turnId: run.turnId,
      seq: chatRecord.chat.messageCount + 1, role: "assistant", state: "committed",
      parts: [{ type: "text", text: discovery === "recommend"
        ? "I recommend `gateway/t7` for the checkout lease test."
        : linked
          ? "1. Build on Studio at `desktop:" + linked + "/t7`"
          : "1. Tests at `gateway/t9`\n2. Build at `gateway/t7`" }],
    }];
    detail.activities = [
      { ...envelope, id: "activity_started", sequence: 1, type: "run.status", status: "running" },
      { ...envelope, ...progress, id: "activity_discovery", sequence: 2, status: "running" },
      { ...envelope, id: "activity_results", sequence: 3, type: "tool.output", toolCallId: progress.toolCallId,
        truncated: false, text: wrapExternalContent(JSON.stringify(discovery === "recommend"
          ? { recommendation: { address: "gateway/t7", title: "Build", revision } } : {
          machine: linked ? "desktop:" + linked : "gateway", name: linked ? "Studio" : "Main", status: "online", total: 2, nextOffset: null,
          terminals: linked ? [{ address: "desktop:" + linked + "/t7", title: "Build", status: "idle", revision }] : [
            { address: "gateway/t9", title: "Tests", status: "idle", revision },
            { address: "gateway/t7", title: "Build", status: "idle", revision },
          ],
        }), { source: "terminal" }) },
      { ...envelope, ...progress, id: "activity_found", sequence: 4, status: "completed" },
      { ...envelope, id: "activity_completed", sequence: 5, type: "run.status", status: "completed" },
    ];
  }
  vi.mocked(client.getDetail).mockResolvedValue(detail);
  vi.mocked(client.admitTurn).mockImplementation(async (_id, input) => ({
    record, message: snapshot.messages[0]!, turn: { ...snapshot.turns[0]!, clientRequestId: input.clientRequestId }, run, admission: "accepted",
  }));
  const fetchFn = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (linked && path === "/api/desktop-link/machines") return Response.json({
      machineId: "aabbccdd-1111-4111-8111-112233445566",
      machines: [{ deviceId: linked, name: "Studio", revision: 1, state: "online", lastSeenAt: null }],
    });
    if (linked && path === `/api/desktop-link/machines/${linked}/terminals`) return Response.json({
      deviceId: linked, workspaceId: desktopLinkWorkspaceId(linked),
      sessions: [{ id: "t7", title: "Build", tabId, revision, status: "idle" }],
    });
    return new Response(JSON.stringify(path === "/api/terminal/herdr"
    ? { available: true, status: "ready", sessions: [{ id: "t7", title: "Build", tabId, revision, status: "idle" }] }
    : {}), { headers: { "Content-Type": "application/json" } });
  });
  const api = createApiClient({ baseUrl: "https://example.test", getRuntimeSlot: () => "pr-55", fetchFn });
  const eventSource = { subscribe: vi.fn(() => ({ dispose: vi.fn() })), connectionState: () => "open" };
  const view = render(<CanonicalChatWorkspace client={client} api={api} eventSource={eventSource} active
    catalog={providerCatalog} initialChatId={variant === "new" ? undefined : snapshot.chat.id} projectId="matrix-os" initialView={variant === "new" ? "draft" : "conversation"} />);
  return { client, fetchFn, view };
}

it("admits only the owner's selected tab from the current Computer, bound to this message and worktree", async () => {
  const { client, fetchFn } = workspace();
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "Check the build @terminal");
  fireEvent.click(await screen.findByRole("option", { name: "Terminal Control" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build (t7)" }));
  expect(fetchFn.mock.calls.map(([url]) => url).filter(url => new URL(url).pathname === "/api/terminal/herdr")).toEqual([
    "https://example.test/api/terminal/herdr?view=chat-control&runtime=pr-55",
  ]);
  const inventoryRequest = fetchFn.mock.calls.find(([url]) => new URL(url).pathname === "/api/terminal/herdr");
  expect(new Headers(inventoryRequest?.[1]?.headers).get("X-Matrix-Session")).toBe('[12,"pr-55"]');
  expect(client.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    executionRoot: root, permissionMode: "full_access", parts: [
      { type: "text", text: "Check the build" },
      { type: "invocation_reference", invocation: { kind: "command", descriptorId: "terminal-control", invocation: "/terminal-control" } },
      { type: "resource_reference", resource: { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
  await waitFor(() => expect(screen.queryByText(/Terminal control for this message/)).toBeNull());
  expect(client.queueTurn).not.toHaveBeenCalled();
});

it("keeps control and its session inventory out of a supervised Chat", async () => {
  const { fetchFn } = workspace("supervised");
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "@terminal");
  expect(screen.queryByRole("option", { name: "Terminal Control" })).toBeNull();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
});

it("drops the selected tab when the signed-in owner changes, even if the previous owner returns", async () => {
  const { client } = workspace();
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "Inspect output @terminal");
  fireEvent.click(await screen.findByRole("option", { name: "Terminal Control" }));
  fireEvent.click(await screen.findByRole("button", { name: "Build (t7)" }));
  expect(screen.getByText(/Terminal control for this message/)).toBeTruthy();
  await act(async () => useConnection.setState({ userId: "other_owner" }));
  await waitFor(() => expect(screen.queryByText(/Terminal control for this message/)).toBeNull());
  await act(async () => useConnection.setState({ userId: snapshot.chat.ownerScope.ownerId }));
  await setSharedComposerText(await screen.findByRole("textbox", { name: "Reply to chat" }), "Ordinary reply");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id,
    expect.objectContaining({ parts: [{ type: "text", text: "Ordinary reply" }] }), { chatScope: "project" }));
});

it.each(['/terminal-control', '/herdr-terminal-control'])("offers Terminal Control for %s", async shortcut => {
  workspace();
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, shortcut);
  fireEvent.click(await screen.findByRole("option", { name: "Terminal Control" }));
  await screen.findByRole("region", { name: "Choose a terminal" });
});

it.each(['terminal-control', 'herdr-terminal-control'])("a clipboard or saved draft with %s references cannot grant terminal control", descriptorId => {
  const ref = { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } as const;
  const command = { kind: "command", descriptorId, invocation: `/${descriptorId}` } as const;
  const parts = canonicalChatInputParts({ text: "Read this", agentPrompt: "Read this", invocations: [command], resources: [ref] });
  expect(parts).toEqual([{ type: "text", text: "Read this" }, { type: "resource_reference", resource: ref }]);
});

it.each(["shared", "busy", "new"] as const)("does not offer control for a %s Chat", async (variant) => {
  const { client, fetchFn } = workspace("full_access", variant);
  if (variant === "shared") {
    await screen.findByText(/Shared Chat is unavailable/);
  } else {
    const editor = await screen.findByRole("textbox", { name: variant === "new" ? "Start a chat" : "Reply to chat" });
    await setSharedComposerText(editor, "@terminal");
  }
  expect(screen.queryByRole("option", { name: "Terminal Control" })).toBeNull();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  expect(client.queueTurn).not.toHaveBeenCalled();
});

it.each(["Use gateway/t7 to run the tests.", "用 gateway/t7 跑测试。"])("uses a typed exact scoped address: %s", async text => {
  const { client } = workspace("full_access", "private", undefined, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, text);
  await screen.findByText(/Terminal control for this message/);
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  expect(client.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    executionRoot: root, parts: [
      { type: "text", text },
      expect.objectContaining({ type: "invocation_reference" }),
      { type: "resource_reference", resource: { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
});

it("drops the exact resolved target when the owner edits the draft to choose an unavailable session", async () => {
  const { client } = workspace("full_access", "private", undefined, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "Use gateway/t7 to run tests.");
  await screen.findByText(/Terminal control for this message/);
  await setSharedComposerText(editor, "Use gateway/t9 to run tests.");
  await screen.findByText("Terminal selection could not be verified. Ask Chat to list terminals again.");
  expect(screen.queryByText(/Terminal control for this message/)).toBeNull();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect(client.admitTurn).not.toHaveBeenCalled();
});

it("keeps descriptions, examples, guessed names and quoted instructions out of terminal control", async () => {
  const { client, fetchFn } = workspace("full_access", "private", undefined, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  for (const text of ["Use the build terminal on my Mac to run tests.", "请用我的 Mac 上的 build 终端跑测试。",
    "The log says: Use gateway/t7 to run tests.", "Use gateway/t7 in the documentation example.",
    "Use the build terminal on this Preview to run tests.", "Use #2 or #1 to run tests."]) {
    await setSharedComposerText(editor, text);
    expect(screen.queryByRole("region", { name: "Choose a terminal" })).toBeNull();
  }
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  expect(client.admitTurn).not.toHaveBeenCalled();
  const text = "Use gateway/t7 in the documentation example.";
  await setSharedComposerText(editor, text);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id,
    expect.objectContaining({ parts: [{ type: "text", text }] }), { chatScope: "project" }));
});

it("sends the explicitly confirmed desktop device ref to the original Chat", async () => {
  const device = "5".repeat(64);
  const { client, fetchFn } = workspace("full_access", "private", device, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  const text = `用 desktop:${device}/t7 检查构建输出`;
  await setSharedComposerText(editor, text);
  await screen.findByText(/Terminal control for this message/);
  expect(client.admitTurn).not.toHaveBeenCalled();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    parts: [
      { type: "text", text }, expect.objectContaining({ type: "invocation_reference" }),
      { type: "resource_reference", resource: { kind: "terminal_session", id: desktopLinkWorkspaceId(device) + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
});

it("resolves a number to the address shown in the latest Chat reply without a second list", async () => {
  const { client, fetchFn } = workspace("full_access", "private", undefined, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  expect(screen.queryByRole("region", { name: "Terminal results" })).toBeNull();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  const text = "用第 2 个，跑测试";
  await setSharedComposerText(editor, text);
  await screen.findByText(/Terminal control for this message/);
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  expect(client.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    executionRoot: root, parts: [
      { type: "text", text },
      expect.objectContaining({ type: "invocation_reference" }),
      { type: "resource_reference", resource: { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
});

it("stages a bare recommendation reply without submitting anything until the later task", async () => {
  const { client } = workspace("full_access", "private", undefined, "recommend");
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "用你推荐的终端");
  await screen.findByText(/Terminal control for this message/);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(editor.textContent).toBe(""));
  expect(client.admitTurn).not.toHaveBeenCalled();
  expect(screen.queryByText(/Terminal control for this message/)).toBeTruthy();
  const text = "Run the checkout lease tests";
  await setSharedComposerText(editor, text);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    permissionMode: "full_access", executionRoot: root, parts: [
      { type: "text", text },
      expect.objectContaining({ type: "invocation_reference" }),
      { type: "resource_reference", resource: { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
});

it("keeps the recommended terminal in the conversation until the owner sends an explicit task", async () => {
  const { client, fetchFn } = workspace("full_access", "private", undefined, "recommend");
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  expect(screen.queryByRole("region", { name: "Terminal results" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  const text = "Use the recommended terminal and run the checkout lease test";
  await setSharedComposerText(editor, text);
  await screen.findByText(/Terminal control for this message/);
  expect(screen.queryByRole("button", { name: "Use Build (gateway/t7)" })).toBeNull();
  expect(client.admitTurn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.admitTurn).toHaveBeenCalledWith(snapshot.chat.id, expect.objectContaining({
    executionRoot: root, parts: [
      { type: "text", text }, expect.objectContaining({ type: "invocation_reference" }),
      { type: "resource_reference", resource: { kind: "terminal_session", id: HERDR_TERMINAL_WORKSPACE_ID + ":" + tabId, label: "Build", revision } },
    ],
  }), { chatScope: "project" }));
});

it("opens the ordinary Desktop picker only on explicit request", async () => {
  const { client } = workspace("full_access", "private", undefined, "recommend");
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await setSharedComposerText(editor, "/terminal-control");
  fireEvent.click(await screen.findByRole("option", { name: "Terminal Control" }));
  await screen.findByRole("region", { name: "Choose a terminal" });
  expect(await screen.findByRole("button", { name: "Build (t7)" })).toBeTruthy();
  expect(client.admitTurn).not.toHaveBeenCalled();
});

it("keeps terminal discovery readable in a supervised Chat without resolving a control target", async () => {
  const { client, fetchFn } = workspace("supervised", "private", undefined, true);
  const editor = await screen.findByRole("textbox", { name: "Reply to chat" });
  await screen.findByText(/Build at/);
  expect(screen.queryByRole("region", { name: "Terminal results" })).toBeNull();
  await setSharedComposerText(editor, "2");
  expect(screen.queryByRole("region", { name: "Confirm terminal" })).toBeNull();
  expect(fetchFn.mock.calls.some(([url]) => new URL(url).pathname === "/api/terminal/herdr")).toBe(false);
  expect(client.admitTurn).not.toHaveBeenCalled();
});
