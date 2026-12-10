import { MatrixClientError } from "@matrix-os/client";
import { readShellChatNavigation } from "../../../shell/src/lib/canonical-chat-client";
import { expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";

it("uses the supplied slot operations for node reads, workspace projects and launches", async () => {
  const request = vi.fn(async () => Response.json({}, { status: 503 }));
  const signal = new AbortController().signal;
  const listNodes = vi.fn(async () => ({ nodes: [] }));
  const listTabs = vi.fn(async () => ({ workspaces: [
    { id: "shared-workspace", scope: "project" as const, projectId: "compiler" },
    { id: "unassigned", scope: "main" as const },
    { id: "unresolved", scope: "project" as const },
  ] }));
  const spawn = vi.fn(async () => { throw new Error("slot unavailable"); });
  const client = createAgentsClient({ request, socketUrl: () => "ws://localhost" }, {
    agents: { nodes: { list: listNodes }, spawn }, terminal: { tabs: { list: listTabs } },
  });
  await expect(client.nodes.list(signal)).resolves.toEqual([]);
  const projects = await client.nodes.workspaceProjects(signal);
  expect([...projects]).toEqual([["shared-workspace", "compiler"], ["unassigned", null]]);
  const input = { target: "tab", name: "Build check", background: false, lifetime: "outlive",
    keep: false, pinSide: false, clientRequestId: "build-check" } as const;
  await expect(client.spawn(input)).rejects.toThrow();
  expect(listNodes).toHaveBeenCalledWith({}, { signal });
  expect(listTabs).toHaveBeenCalledWith({}, { signal });
  expect(spawn).toHaveBeenCalledWith(input);
  expect(request).not.toHaveBeenCalled();
});


it("requests node reply facts from the same slot and retries the legacy shape once", async () => {
  const request = vi.fn();
  const signal = new AbortController().signal;
  const list = vi.fn()
    .mockRejectedValueOnce(new MatrixClientError("invalid_request"))
    .mockResolvedValueOnce({ nodes: [] });
  const client = createAgentsClient({ request, socketUrl: () => "ws://localhost" }, {
    agents: { nodes: { list }, spawn: vi.fn() }, terminal: { tabs: { list: vi.fn() } },
  });
  await expect(client.nodes.list(signal, true)).resolves.toEqual([]);
  expect(list.mock.calls).toEqual([[{ includeLastReplyAt: true }, { signal }], [{}, { signal }]]);
  expect(request).not.toHaveBeenCalled();
});

it("includes active runs from the selected computer's Chat navigation snapshot and reports partial inventory", async () => {
  const at = "2026-12-09T12:00:00Z";
  const item = (id: string, title: string) => ({
    chat: { id, title, createdAt: at, updatedAt: at, lifecycle: "active", attention: "none", revision: 1, messageCount: 1 },
    readState: { unread: false, markedUnread: false, version: 0, latestIncomingSeq: 0, readThroughSeq: 0 },
    classification: { kind: "ordinary" }, persistence: "personal",
  });
  const request = vi.fn(async () => Response.json({ version: 1, truncated: true, items: [
    item("chat_idle", "Idle conversation"),
    { ...item("chat_wait", "Waiting for input"), activeRun: { runId: "run_wait", turnId: "cturn_wait", status: "waiting_for_input" } },
  ] }));
  const client = createAgentsClient({ request, socketUrl: () => "ws://localhost", chatNavigation: signal => readShellChatNavigation(request, signal) });
  expect(await client.chatRuns!(new AbortController().signal)).toEqual({ chats: [{ id: "chat_wait", title: "Waiting for input", needsYou: true }], truncated: true });
  expect(request).toHaveBeenCalledWith("/api/chat-navigation?version=1&limit=100", expect.objectContaining({ signal: expect.anything() }));
});
