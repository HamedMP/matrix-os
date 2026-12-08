import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";
// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import React, { StrictMode, type ReactNode } from "react";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));

function record(id: string, title: string, revision = 0) {
  return {
    chat: {
      id, ownerScope: { type: "personal" as const, ownerId: "owner_shell" }, title, titleVersion: revision,
      lifecycle: "active" as const, attention: "none" as const, revision, messageCount: 1,
      currentSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" },
      createdAt: "2026-08-31T00:00:00.000Z", updatedAt: "2026-08-31T00:00:00.000Z",
    },
  };
}

function detail(id: string, title: string, revision = 0) {
  return {
    record: record(id, title, revision),
    messages: [{
      id: `msg_${id}`, chatId: id, seq: 1, role: "assistant", state: "committed",
      parts: [{ type: "text", text: title }], createdAt: "2026-08-31T00:00:00.000Z",
    }],
    turns: [], runs: [], activities: [],
  };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("canonical shell Chat state", () => {
  it("keeps a changed archive intact through the state and client deletion wrappers", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        if (url.includes("/archived?") && new URL(url).searchParams.get("baseRevision") === "3") {
          return Response.json({ error: "Chat changed" }, { status: 409 });
        }
        return Response.json({ chatId: "chat_a", deletedAt: "2026-08-31T00:00:01.000Z" });
      }
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "Restored chat", 4)] });
      if (url.includes("/api/chats/chat_a?")) return Response.json(detail("chat_a", "Restored chat", 4));
      throw new Error("Unexpected archive deletion fixture request");
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(1));
    await act(async () => { await expect(result.current.archiveClient.delete("chat_a", "req_guarded_delete", 3)).rejects.toThrow(); });
    expect(result.current.conversations.map(chat => chat.id)).toContain("chat_a");
    expect(fetchFn.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
  });
  it.each(["running", "completed"] as const)("projects the %s canonical run's worktree into Web file scope", async stage => {
    const { snapshot } = createCanonicalChatFixture(stage);
    const { project: _project, providerBinding: _binding, activeRun, ...chat } = snapshot.chat;
    const current = { chat, projectId: "project_test", ...(activeRun ? { activeRun } : {}) };
    const details = { record: current, messages: snapshot.messages, turns: snapshot.turns, activities: snapshot.activities,
      runs: snapshot.runs.map(run => ({ ...run, executionRoot: { kind: "worktree", projectId: "project_test", worktreeId: "wt_branch" } })) };
    stubLegacyChatFetch(vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [current] });
      if (url.includes(`/api/chats/${chat.id}?`)) return Response.json(details);
      throw new Error("Unexpected file-scope fixture request");
    }));
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));
    expect(result.current.chatFileScope).toEqual({ kind: "project", projectId: "project_test", worktreeId: "wt_branch" });
  });
  it("submits the digest from the displayed active approval in Web Chat", async () => {
    const actionDigest = "e".repeat(64);
    const { snapshot } = createCanonicalChatFixture("approval_required");
    const run = snapshot.runs[0]!;
    const { project: _project, providerBinding: _binding, activeRun, ...chat } = snapshot.chat;
    const recordWithRun = { chat, activeRun };
    const details = { record: recordWithRun, messages: snapshot.messages, turns: snapshot.turns,
      runs: snapshot.runs, activities: [...snapshot.activities, { id: "evt_drive_approval", chatId: snapshot.chat.id,
        runId: run.id, occurredAt: run.updatedAt, type: "approval.requested", approvalId: "approval_drive",
        title: "List three files", risk: "low", allowedDecisions: ["approve", "decline"], actionDigest }] };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [recordWithRun] });
      if (url.includes(`/api/chats/${snapshot.chat.id}?`)) return Response.json(details);
      if (url.includes("/approvals/")) return Response.json({ approvalId: "approval_drive", decision: "approve", submission: "accepted" });
      throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages.some(message =>
      message.metadata?.canonicalApproval?.actionDigest === actionDigest)).toBe(true));
    await act(async () => { await result.current.submitApproval?.(run.id, "approval_drive", "approve"); });
    const approvalCall = fetchFn.mock.calls.find(([url]) => url.includes("/approvals/"));
    expect(JSON.parse(String(approvalCall?.[1]?.body))).toMatchObject({ actionDigest, decision: "approve" });
  });
  it("uses streamed invalidations without polling an active Run while attached", async () => {
    vi.useFakeTimers();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const streamResponse = new Response(new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller; },
    }), { headers: { "content-type": "text/event-stream" } });
    const runningRecord = {
      ...record("chat_stream", "Before"),
      activeRun: { runId: "run_stream", turnId: "cturn_stream", status: "running" as const },
    };
    let detailCalls = 0;
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/chats/events?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&eventVersion=2&fundingVersion=1&importSourceVersion=1")) return streamResponse;
      if (url.includes("/api/chats?")) return Response.json({ items: [runningRecord] });
      if (url.includes("/api/chats/chat_stream?")) {
        detailCalls += 1;
        return Response.json({
          ...detail("chat_stream", detailCalls === 1 ? "Before" : "After", detailCalls),
          record: { ...runningRecord, chat: { ...runningRecord.chat, revision: detailCalls } },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);

    try {
      const { result } = renderHook(() => useCanonicalChatState(), {
        wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>,
      });
      await act(async () => {
        for (let index = 0; index < 10; index += 1) await Promise.resolve();
      });
      expect(result.current.messages[0]?.content).toBe("Before");

      streamController.enqueue(new TextEncoder().encode([
        'data: {"type":"chat.stream.attached"}',
        "",
        'data: {"type":"chat.replay.end","nextCursor":1}',
        "",
        'id: 2',
        'data: {"type":"chat.event","event":{"cursor":2,"chatId":"chat_stream","revision":2,"eventType":"run.message","createdAt":"2026-09-04T00:00:00.000Z"}}',
        "",
        'id: 3',
        'data: {"type":"chat.event","event":{"cursor":3,"chatId":"chat_stream","revision":3,"eventType":"run.message","createdAt":"2026-09-04T00:00:01.000Z"}}',
        "",
        'id: 4',
        'data: {"type":"chat.event","event":{"cursor":4,"chatId":"chat_stream","revision":4,"eventType":"run.message","createdAt":"2026-09-04T00:00:02.000Z"}}',
        "",
        "",
      ].join("\n")));
      await act(async () => {
        for (let index = 0; index < 10; index += 1) await Promise.resolve();
      });
      expect(detailCalls).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(199); });
      expect(detailCalls).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(result.current.messages[0]?.content).toBe("After");
      expect(detailCalls).toBe(2);

      await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
      expect(detailCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a two-second snapshot fallback while the event stream is still attaching", async () => {
    vi.useFakeTimers();
    const streamResponse = new Response(new ReadableStream<Uint8Array>(), {
      headers: { "content-type": "text/event-stream" },
    });
    const runningRecord = {
      ...record("chat_fallback", "Fallback"),
      activeRun: { runId: "run_fallback", turnId: "cturn_fallback", status: "running" as const },
    };
    let detailCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string) => {
      if (url.endsWith("/api/chats/events?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&eventVersion=2&fundingVersion=1&importSourceVersion=1")) return streamResponse;
      if (url.includes("/api/chats?")) return Response.json({ items: [runningRecord] });
      if (url.includes("/api/chats/chat_fallback?")) {
        detailCalls += 1;
        return Response.json({ ...detail("chat_fallback", "Fallback", detailCalls), record: runningRecord });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));

    try {
      const { unmount } = renderHook(() => useCanonicalChatState());
      await act(async () => {
        for (let index = 0; index < 10; index += 1) await Promise.resolve();
      });
      expect(detailCalls).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_900); });
      expect(detailCalls).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(detailCalls).toBe(2);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renames through canonical persistence and synchronizes list and active title projections", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && init?.method === undefined) {
        return Response.json({ items: [record("chat_a", "Old title", 3)] });
      }
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        return Response.json(detail("chat_a", "Old title", 3));
      }
      if (url.endsWith("/api/chats/chat_a/title?readStateVersion=1&fundingVersion=1&importSourceVersion=1") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ expectedTitleVersion: 3, title: "New title" });
        return Response.json(record("chat_a", "New title", 4));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations[0]?.title).toBe("Old title"));
    const savedVersion = vi.fn();
    await act(async () => {
      await expect(result.current.renameConversation?.("chat_a", "New title", savedVersion)).resolves.toBe(true);
    });
    expect(savedVersion).toHaveBeenCalledWith(4);

    expect(result.current.conversations[0]?.title).toBe("New title");
    expect(result.current.activeConversationTitle).toBe("New title");
  });

  it("preserves the transcript when a link opens the already selected Chat", async () => {
    const source = detail("chat_source", "Scheduled reply");
    stubLegacyChatFetch(vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [source.record] });
      if (url.includes("/api/chats/chat_source?")) return Response.json(source);
      throw new Error(`Unexpected request: ${url}`);
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Scheduled reply"));
    act(() => result.current.switchConversation("chat_source"));

    expect(result.current.sessionId).toBe("chat_source");
    expect(result.current.messages[0]?.content).toBe("Scheduled reply");
  });

  it("deletes a Chat and leaves it when it was the active Chat", async () => {
    let deleteUrl: string | undefined;
    stubLegacyChatFetch(vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && init?.method === undefined) {
        return Response.json({ items: deleteUrl ? [record("chat_b", "Keep")] : [record("chat_a", "Remove"), record("chat_b", "Keep")] });
      }
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) return Response.json(detail("chat_a", "Remove"));
      if (url.includes("/api/chats/chat_a?clientRequestId=req_") && init?.method === "DELETE") {
        deleteUrl = url;
        return Response.json({ chatId: "chat_a", deletedAt: "2026-08-31T00:00:01.000Z" });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(2));
    act(() => result.current.switchConversation("chat_a"));
    await act(async () => {
      await expect(result.current.deleteConversation?.("chat_a")).resolves.toBe(true);
    });

    expect(deleteUrl).toBeDefined();
    expect(result.current.conversations.map((conversation) => conversation.id)).toEqual(["chat_b"]);
    expect(result.current.sessionId).toBeUndefined();
  });

  it("keeps a Chat listed when deletion fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubLegacyChatFetch(vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && init?.method === undefined) return Response.json({ items: [record("chat_a", "Busy")] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) return Response.json(detail("chat_a", "Busy"));
      if (init?.method === "DELETE") return Response.json({ error: { code: "chat_busy" } }, { status: 409 });
      throw new Error(`Unexpected request: ${url}`);
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(1));
    await act(async () => {
      await expect(result.current.deleteConversation?.("chat_a")).resolves.toBe(false);
    });

    expect(result.current.conversations.map((conversation) => conversation.id)).toEqual(["chat_a"]);
  });

  it("archives a Chat with its current revision and offers a restore operation", async () => {
    const lifecycleRequests: Array<{ lifecycle: string; baseRevision: number }> = [];
    stubLegacyChatFetch(vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && init?.method === undefined) return Response.json({ items: [record("chat_a", "Archive me")] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) return Response.json(detail("chat_a", "Archive me"));
      if (url.includes("/api/chats/chat_a/lifecycle?") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { lifecycle: "active" | "archived"; baseRevision: number };
        lifecycleRequests.push(body);
        return Response.json({ ...record("chat_a", "Archive me", body.baseRevision + 1), chat: {
          ...record("chat_a", "Archive me", body.baseRevision + 1).chat, lifecycle: body.lifecycle,
        } });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(1));
    await act(async () => { await expect(result.current.archiveConversation?.("chat_a")).resolves.toEqual({ chatId: "chat_a", revision: 1 }); });
    expect(lifecycleRequests).toEqual([{ lifecycle: "archived", baseRevision: 0 }]);
    expect(result.current.conversations).toHaveLength(0);
  });
  it.each([true, false])("restored Search chat Undo clears selection only after archive succeeds (%s)", async succeeds => {
    let lifecycle = "archived";
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && !init?.method) return Response.json({ items: [] });
      if (url.includes("/api/chats/chat_a?") && !init?.method) return Response.json(detail("chat_a", "Restored answer", 1));
      if (url.includes("/api/chats/chat_a/lifecycle?") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        if (body.lifecycle === "archived" && !succeeds) return Response.json({ error: { code: "chat_busy" } }, { status: 409 });
        lifecycle = body.lifecycle;
        return Response.json({ ...record("chat_a", "Restored answer", body.baseRevision + 1), chat: {
          ...record("chat_a", "Restored answer", body.baseRevision + 1).chat, lifecycle,
        } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await act(async () => { await result.current.archiveClient.updateLifecycle("chat_a", { lifecycle: "active", baseRevision: 0 }); });
    act(() => result.current.switchConversation("chat_a"));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Restored answer"));
    await act(async () => {
      const operation = result.current.archiveClient.updateLifecycle("chat_a", { lifecycle: "archived", baseRevision: 1 });
      if (succeeds) await operation;
      else await expect(operation).rejects.toThrow();
    });
    expect(result.current.sessionId).toBe(succeeds ? undefined : "chat_a");
    expect(result.current.messages).toHaveLength(succeeds ? 0 : 1);
    expect(lifecycle).toBe(succeeds ? "archived" : "active");
  });
  it("archives a paged Chat absent from the initial rail list", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && !init?.method) return Response.json({ items: [] });
      if (url.includes("/api/chats/chat_paged?") && !init?.method) return Response.json(detail("chat_paged", "Older chat", 7));
      if (url.includes("/api/chats/chat_paged/lifecycle?") && init?.method === "PATCH") return Response.json(record("chat_paged", "Older chat", 8));
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(0));
    await act(async () => { await expect(result.current.archiveConversation?.("chat_paged")).resolves.toEqual({ chatId: "chat_paged", revision: 8 }); });
    expect(fetchFn).toHaveBeenCalledWith(expect.stringContaining("/api/chats/chat_paged/lifecycle?"), expect.objectContaining({ method: "PATCH" }));
  });
  it("renames a paged Chat absent from the initial rail list", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && !init?.method) return Response.json({ items: [] });
      if (url.includes("/api/chats/chat_paged?") && !init?.method) return Response.json(detail("chat_paged", "Older chat", 7));
      if (url.includes("/api/chats/chat_paged/title?") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ expectedTitleVersion: 7, title: "Renamed" });
        return Response.json(record("chat_paged", "Renamed", 8));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.conversations).toHaveLength(0));
    await act(async () => { await expect(result.current.renameConversation?.("chat_paged", "Renamed")).resolves.toBe(true); });
    expect(fetchFn).toHaveBeenCalledWith(expect.stringContaining("/api/chats/chat_paged/title?"), expect.objectContaining({ method: "PATCH" }));
  });
  it("does not let an older rename response regress a newer canonical refresh", async () => {
    let resolveRename!: (response: Response) => void;
    const renameResponse = new Promise<Response>((resolve) => { resolveRename = resolve; });
    let detailCalls = 0;
    let listCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && init?.method === undefined) {
        listCalls += 1;
        return Response.json({ items: [record("chat_a", listCalls === 1 ? "Initial" : "Newest refresh", listCalls === 1 ? 3 : 5)] });
      }
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        detailCalls += 1;
        return Response.json(detail("chat_a", detailCalls === 1 ? "Initial" : "Newest refresh", detailCalls === 1 ? 3 : 5));
      }
      if (url.endsWith("/api/chats/chat_a/title?readStateVersion=1&fundingVersion=1&importSourceVersion=1") && init?.method === "PATCH") return renameResponse;
      throw new Error(`Unexpected request: ${url}`);
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.activeConversationTitle).toBe("Initial"));
    let rename!: Promise<boolean>;
    act(() => { rename = result.current.renameConversation!("chat_a", "Renamed"); });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.activeConversationTitle).toBe("Newest refresh"));
    resolveRename(Response.json(record("chat_a", "Renamed", 4)));
    await act(async () => { await rename; });

    expect(result.current.conversations[0]?.title).toBe("Newest refresh");
    expect(result.current.activeConversationTitle).toBe("Newest refresh");
  });

  it("retains a successful title when an older list and detail finish after rename", async () => {
    let staleList!: (response: Response) => void;
    let staleDetail!: (response: Response) => void;
    let listCalls = 0;
    let detailCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) {
        if (++listCalls === 1) return Response.json({ items: [record("chat_a", "Initial", 3)] });
        return new Promise<Response>((resolve) => { staleList = resolve; });
      }
      if (url.includes("/api/chats/chat_a?")) {
        if (++detailCalls === 1) return Response.json(detail("chat_a", "Initial", 3));
        return new Promise<Response>((resolve) => { staleDetail = resolve; });
      }
      if (url.endsWith("/title?readStateVersion=1&fundingVersion=1&importSourceVersion=1") && init?.method === "PATCH") return Response.json(record("chat_a", "Manual", 4));
      throw new Error("Unexpected request");
    }));
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.activeConversationTitle).toBe("Initial"));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(staleDetail).toBeDefined());
    await act(async () => { await result.current.renameConversation!("chat_a", "Manual"); });
    await act(async () => {
      staleList(Response.json({ items: [record("chat_a", "Initial", 3)] }));
      staleDetail(Response.json(detail("chat_a", "Initial", 3)));
    });
    expect(result.current.activeConversationTitle).toBe("Manual");
    expect(result.current.conversations[0].title).toBe("Manual");
  });

  it("ignores an out-of-order detail response after switching chats", async () => {
    let resolveA: ((response: Response) => void) | undefined;
    const detailA = new Promise<Response>((resolve) => { resolveA = resolve; });
    stubLegacyChatFetch( vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "A"), record("chat_b", "B")] });
      if (url.includes("/api/chats/chat_a?")) return detailA;
      if (url.includes("/api/chats/chat_b?")) return Response.json(detail("chat_b", "B"));
      throw new Error("Unexpected request");
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.sessionId).toBe("chat_a"));
    act(() => result.current.switchConversation("chat_b"));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("B"));
    resolveA!(Response.json(detail("chat_a", "A")));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.sessionId).toBe("chat_b");
    expect(result.current.messages[0]?.content).toBe("B");
  });

  it("keeps the newest same-chat detail revision when requests resolve out of order", async () => {
    let resolveFirst: ((response: Response) => void) | undefined;
    const firstDetail = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    let detailCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "A")] });
      if (url.includes("/api/chats/chat_a?")) {
        detailCalls += 1;
        return detailCalls === 1
          ? firstDetail
          : Response.json(detail("chat_a", "Newest", 2));
      }
      throw new Error("Unexpected request");
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.sessionId).toBe("chat_a"));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Newest"));
    resolveFirst!(Response.json(detail("chat_a", "Stale", 1)));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.messages[0]?.content).toBe("Newest");
  });

  it("does not expose an error from a superseded same-chat detail request", async () => {
    let rejectFirst: ((error: Error) => void) | undefined;
    const firstDetail = new Promise<Response>((_resolve, reject) => { rejectFirst = reject; });
    let detailCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "A")] });
      if (url.includes("/api/chats/chat_a?")) {
        detailCalls += 1;
        return detailCalls === 1
          ? firstDetail
          : Response.json(detail("chat_a", "Current", 2));
      }
      throw new Error("Unexpected request");
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.sessionId).toBe("chat_a"));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Current"));
    rejectFirst!(new Error("stale private failure"));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.messages.map((message) => message.content))
      .toEqual(["Current"]);
  });

  it("does not regress a chat when a later refresh returns an older revision", async () => {
    let detailCalls = 0;
    stubLegacyChatFetch( vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "A", 2)] });
      if (url.includes("/api/chats/chat_a?")) {
        detailCalls += 1;
        return Response.json(detail("chat_a", detailCalls === 1 ? "Revision two" : "Revision one", detailCalls === 1 ? 2 : 1));
      }
      throw new Error("Unexpected request");
    }));

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Revision two"));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(detailCalls).toBe(2));

    expect(result.current.messages[0]?.content).toBe("Revision two");
  });

  it("deletes uploaded attachment files when canonical turn admission fails", async () => {
    const existingRecord = record("chat_a", "A");
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [existingRecord] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        return Response.json(detail("chat_a", "A"));
      }
      if (url.includes("/api/files/blob?") && init?.method === "PUT") {
        const parsed = new URL(url);
        const path = parsed.searchParams.get("path")!;
        return Response.json({ ok: true, path, size: 5 });
      }
      if (url.endsWith("/api/chats/chat_a/turns?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&fundingVersion=1&importSourceVersion=1")) {
        return Response.json({ error: { code: "provider_unavailable", safeMessage: "Do not render upstream details", retryable: true } }, { status: 409 });
      }
      if (url.includes("/api/files/blob?") && init?.method === "DELETE") {
        const parsed = new URL(url);
        return Response.json({ ok: true, path: parsed.searchParams.get("path"), deleted: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);
    vi.stubGlobal("crypto", { randomUUID: () => "stable-id" });
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.sessionId).toBe("chat_a"));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("A"));

    act(() => void result.current.submitMessage("Review this", [{
      name: "notes.txt",
      type: "text/plain",
      data: "data:text/plain;base64,aGVsbG8=",
    }], {
      instanceId: "pi_default",
      model: "anthropic:claude-sonnet-5",
      interactionMode: "supervised",
      permissionMode: "default",
    }));

    await waitFor(() => expect(fetchFn.mock.calls.some(([url, init]) =>
      String(url).includes("/api/files/blob?") && (init as RequestInit | undefined)?.method === "DELETE"))
      .toBe(true));
    expect(result.current.messages.at(-1)?.content).toBe("Connection unavailable. Check Agents & providers.");
  });

  it("waits for parallel uploads to settle before deleting partial successes", async () => {
    const existingRecord = record("chat_a", "A");
    let uploadCount = 0;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [existingRecord] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        return Response.json(detail("chat_a", "A"));
      }
      if (url.includes("/api/files/blob?") && init?.method === "PUT") {
        uploadCount += 1;
        if (uploadCount === 1) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          const path = new URL(url).searchParams.get("path")!;
          return Response.json({ ok: true, path, size: 5 });
        }
        return Response.json({ error: "payload_too_large" }, { status: 413 });
      }
      if (url.includes("/api/files/blob?") && init?.method === "DELETE") {
        const path = new URL(url).searchParams.get("path")!;
        return Response.json({ ok: true, path, deleted: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);
    vi.stubGlobal("crypto", { randomUUID: vi.fn()
      .mockReturnValueOnce("first-id")
      .mockReturnValueOnce("second-id") });
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("A"));

    act(() => void result.current.submitMessage("Review these", [{
      name: "first.txt", type: "text/plain", data: "data:text/plain;base64,aGVsbG8=",
    }, {
      name: "second.txt", type: "text/plain", data: "data:text/plain;base64,aGVsbG8=",
    }], {
      instanceId: "pi_default", model: "anthropic:claude-sonnet-5",
      interactionMode: "supervised", permissionMode: "default",
    }));

    await waitFor(() => expect(fetchFn.mock.calls.filter(([, init]) =>
      (init as RequestInit | undefined)?.method === "DELETE")).toHaveLength(1));
    expect(fetchFn.mock.calls.some(([url]) => String(url).endsWith("/api/chats/chat_a/turns?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&fundingVersion=1&importSourceVersion=1"))).toBe(false);
  });

  it("keeps uploaded files when admission outcome is ambiguous", async () => {
    const existingRecord = record("chat_a", "A");
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [existingRecord] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        return Response.json(detail("chat_a", "A"));
      }
      if (url.includes("/api/files/blob?") && init?.method === "PUT") {
        const path = new URL(url).searchParams.get("path")!;
        return Response.json({ ok: true, path, size: 5 });
      }
      if (url.endsWith("/api/chats/chat_a/turns?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&fundingVersion=1&importSourceVersion=1")) {
        return Response.json({ error: "unavailable" }, { status: 503 });
      }
      if (url.includes("/api/files/blob?") && init?.method === "DELETE") {
        throw new Error("ambiguous admission must not delete the upload");
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);
    vi.stubGlobal("crypto", { randomUUID: () => "stable-id" });
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("A"));

    act(() => void result.current.submitMessage("Review this", [{
      name: "notes.txt", type: "text/plain", data: "data:text/plain;base64,aGVsbG8=",
    }], {
      instanceId: "pi_default", model: "anthropic:claude-sonnet-5",
      interactionMode: "supervised", permissionMode: "default",
    }));

    await waitFor(() => expect(result.current.messages.at(-1)?.content)
      .toBe("Message status is unconfirmed. You can retry safely."));
    expect(fetchFn.mock.calls.some(([, init]) =>
      (init as RequestInit | undefined)?.method === "DELETE")).toBe(false);
  });

  it("reuses fresh navigation and refreshes active detail when the shell regains focus", async () => {
    let detailCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [record("chat_a", "A")] });
      if (url.includes("/api/chats/chat_a?")) {
        detailCalls += 1;
        return Response.json(detail("chat_a", detailCalls === 1 ? "Before" : "After"));
      }
      throw new Error("Unexpected request");
    });
    stubLegacyChatFetch( fetchMock);

    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("Before"));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.messages[0]?.content).toBe("After"));

    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chats?"))).toHaveLength(1);
  });

  it("refuses a reused approval id when its carried run is no longer active", async () => {
    const currentRecord = {
      ...record("chat_a", "A"),
      activeRun: { runId: "run_current", turnId: "cturn_current", status: "waiting_for_approval" as const },
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [currentRecord] });
      if (url.includes("/api/chats/chat_a?") && init?.method === undefined) {
        return Response.json({
          ...detail("chat_a", "A"),
          record: currentRecord,
          messages: [{
            id: "msg_old_approval", chatId: "chat_a", seq: 1, role: "system", state: "committed",
            runId: "run_previous", parts: [{
              type: "approval_request", approvalId: "approval_reused", title: "Old command",
              description: "Allow the old command?", risk: "medium", allowedDecisions: ["approve", "decline"],
            }], createdAt: "2026-08-31T00:00:00.000Z",
          }],
        });
      }
      if (url.includes("/approvals/")) throw new Error(`Wrong approval run: ${url}`);
      throw new Error(`Unexpected request: ${url}`);
    });
    stubLegacyChatFetch( fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages[0]?.metadata?.canonicalApproval)
      .toMatchObject({ runId: "run_previous", approvalId: "approval_reused" }));

    await act(async () => {
      await result.current.submitApproval?.("run_previous", "approval_reused", "approve");
    });

    expect(result.current.messages.at(-1)?.content)
      .toBe("The approval could not be submitted. Refresh and try again.");
    expect(fetchFn.mock.calls.some(([url]) => String(url).includes("/approvals/"))).toBe(false);
    expect(fetchFn.mock.calls.some(([url]) =>
      String(url).includes("/runs/run_current/approvals/approval_reused"))).toBe(false);
  });
});

it("loads unread results beyond the first page", async () => {
  const fetchFn = vi.fn(async (input: string) => {
    const url = new URL(input, "http://localhost");
    if (url.pathname.endsWith("/events")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (url.pathname === "/api/chats") {
      const item = (id: string) => ({ ...record(id, id), readState: { unread: true, markedUnread: true, version: 1, readThroughSeq: 0, latestIncomingSeq: 0 } });
      return Response.json(url.searchParams.has("cursor") ? { items: [item("chat_second")] }
        : { items: [item("chat_first")], nextCursor: "chatcur_page_two" });
    }
    return Response.json(detail("chat_first", "chat_first"));
  });
  stubLegacyChatFetch( fetchFn);
  const { result, unmount } = renderHook(() => useCanonicalChatState());
  await act(async () => { result.current.setUnreadOnly?.(true); });
  await waitFor(() => expect(result.current.conversations.map(item => item.id)).toEqual(["chat_first", "chat_second"]));
  unmount();
});

it("only submits a selected skill to its bound project and requests that checkout explicitly", async () => {
  const chat = { ...record("chat_project_skill", "Project chat", 1), projectId: "proj_one" };
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [chat] });
    if (url.includes("/api/chats/chat_project_skill?")) return Response.json({
      ...detail("chat_project_skill", "Project chat", 1), record: chat,
    });
    if (url.includes("/api/chats/chat_project_skill/turns") && init?.method === "POST") {
      return Response.json({ error: "fixture rejection" }, { status: 400 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.messages[0]?.content).toBe("Project chat"));

  const options = { instanceId: "pi_default", model: "anthropic:claude-sonnet-5", interactionMode: "default", permissionMode: "supervised" };
  await act(async () => {
    expect(await result.current.submitMessage("Read .agents/skills/review/SKILL.md", undefined, {
      ...options, projectSkillProjectId: "proj_two",
    })).toBe(false);
  });
  expect(fetchFn.mock.calls.some(([url]) => url.includes("/turns"))).toBe(false);

  await act(async () => {
    await result.current.submitMessage("Read .agents/skills/review/SKILL.md", undefined, {
      ...options, projectSkillProjectId: "proj_one",
    });
  });
  const sent = fetchFn.mock.calls.find(([url]) => url.includes("/turns"));
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({
    executionRoot: { kind: "project", projectId: "proj_one" },
    parts: [{ type: "text", text: "Read .agents/skills/review/SKILL.md" }],
  });
});

it("keeps the selected Chat's checkout pending while its first detail loads", async () => {
  const source = { ...record("chat_source", "Previous chat"), projectId: "proj_one" };
  const destination = { ...record("chat_opening", "Project setup"), projectId: "proj_one" };
  const detailResponse = Promise.withResolvers<Response>();
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [source] });
    if (url.includes("/api/chats/chat_source?")) return Response.json({
      ...detail("chat_source", "Previous chat"), record: source,
    });
    if (url.includes("/api/chats/chat_opening?")) return detailResponse.promise;
    throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
  });
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.messages[0]?.content).toBe("Previous chat"));

  act(() => result.current.switchConversation("chat_opening"));
  try {
    expect(result.current.sessionId).toBe("chat_opening");
    expect(result.current.messages).toEqual([]);
    expect(result.current.chatFileScope).toEqual({ kind: "unavailable" });
    expect(result.current.projectSkillRootAvailable).toBe("pending");
    await act(async () => {
      expect(await result.current.submitMessage("Use the selected skill.", undefined, {
        instanceId: "pi_default", model: "anthropic:claude-sonnet-5", interactionMode: "default", permissionMode: "supervised",
        projectSkillProjectId: "proj_one",
      })).toBe(false);
    });
    expect(fetchFn.mock.calls.some(([url, init]) => init?.method === "POST" && /\/(?:queued-)?turns$/.test(url))).toBe(false);
  } finally {
    await act(async () => {
      detailResponse.resolve(Response.json({
        ...detail("chat_opening", "Project setup"), record: destination,
      }));
    });
  }
  await waitFor(() => expect(result.current.messages[0]?.content).toBe("Project setup"));
  expect(result.current.projectSkillRootAvailable).toBe(true);
});

it("keeps an unresolved streamed run root distinct from a different checkout", async () => {
  const { snapshot } = createCanonicalChatFixture("running");
  const { project, providerBinding: _binding, activeRun, ...chat } = snapshot.chat;
  const projectId = project!.projectId;
  const current = { chat, projectId, activeRun };
  const fetchFn = vi.fn(async (url: string) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [current] });
    if (url.includes(`/api/chats/${chat.id}?`)) return Response.json({
      record: current, messages: snapshot.messages, turns: snapshot.turns, activities: [], runs: [],
    });
    throw new Error(`Unexpected request: ${url}`);
  });
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));
  expect(result.current.projectSkillRootAvailable).toBe("pending");
  await act(async () => {
    expect(await result.current.submitMessage("Use the selected skill.", undefined, {
      instanceId: "codex_fixture", model: "gpt-5.6-sol", interactionMode: "default", permissionMode: "supervised",
      projectSkillProjectId: projectId,
    })).toBe(false);
  });
  expect(fetchFn.mock.calls.some(([url]) => /\/(?:queued-)?turns$/.test(url))).toBe(false);
});

it.each(["primary checkout", "other project", "worktree"] as const)(
  "queues a skill-only draft only for the active run's primary checkout (%s)",
  async (scope) => {
    const { snapshot } = createCanonicalChatFixture("running");
    const { project, providerBinding: _binding, activeRun, ...chat } = snapshot.chat;
    const projectId = project!.projectId;
    const root = { kind: "project" as const, projectId };
    const current = { chat, projectId, activeRun };
    const runs = scope === "worktree" ? snapshot.runs.map(run => ({
      ...run, executionRoot: { kind: "worktree", projectId, worktreeId: "worktree_one" },
    })) : snapshot.runs;
    const prompt = "Read .agents/skills/review/SKILL.md";
    const queued: CanonicalChatQueuedTurn = {
      id: "qturn_project_skill", chatId: chat.id, clientRequestId: "req_project_skill", position: 1,
      parts: [{ type: "text", text: prompt }], selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
      interactionMode: "default", permissionMode: "supervised", executionRoot: root,
      createdAt: chat.createdAt, updatedAt: chat.updatedAt,
    };
    let queuedTurns: CanonicalChatQueuedTurn[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?")) return Response.json({ items: [current] });
      if (url.includes(`/api/chats/${chat.id}?`)) return Response.json({
        record: current, messages: snapshot.messages, turns: snapshot.turns, activities: snapshot.activities, runs, queuedTurns,
      });
      if (new URL(url).pathname === `/api/chats/${chat.id}/queued-turns` && init?.method === "POST") {
        queuedTurns = [queued];
        return Response.json({ queuedTurn: queued, queueDepth: 1 }, { status: 201 });
      }
      if (url.includes(`/api/chats/${chat.id}/turns`) && init?.method === "POST") {
        return Response.json({ error: "Unexpected direct turn" }, { status: 400 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubLegacyChatFetch(fetchFn);
    const { result } = renderHook(() => useCanonicalChatState());
    await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));
    expect(result.current.busy).toBe(true);
    expect(result.current.projectSkillRootAvailable).toBe(scope !== "worktree");

    let accepted: unknown;
    await act(async () => {
      accepted = await result.current.submitMessage(prompt, undefined, {
        instanceId: "codex_fixture", model: "gpt-5.6-sol", interactionMode: "default", permissionMode: "supervised",
        clientRequestId: "req_project_skill", projectSkillProjectId: scope === "other project" ? "proj_other" : projectId,
      });
    });
    const admissions = fetchFn.mock.calls.filter(([url, init]) => init?.method === "POST" && /\/(queued-)?turns(?:\?|$)/.test(url));
    if (scope === "primary checkout") {
      expect(admissions.map(([url]) => new URL(url).pathname)).toEqual([`/api/chats/${chat.id}/queued-turns`]);
      expect(JSON.parse(String(admissions[0]?.[1]?.body))).toMatchObject({
        clientRequestId: "req_project_skill", executionRoot: root, parts: [{ type: "text", text: prompt }],
      });
      expect(accepted).toBe(true);
      expect(result.current.queuedTurns).toEqual([queued]);
    } else {
      expect(admissions).toEqual([]);
      expect(accepted).toBe(false);
    }
  },
);

it.each(["worktree", "foreign project"] as const)("withholds primary checkout skills after a %s run", async scope => {
  const { snapshot } = createCanonicalChatFixture("completed");
  const { project, providerBinding: _binding, activeRun: _active, ...chat } = snapshot.chat;
  const projectId = project!.projectId;
  const current = { chat, projectId };
  const fetchFn = vi.fn(async (url: string) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [current] });
    if (url.includes(`/api/chats/${chat.id}?`)) return Response.json({
      record: current, messages: snapshot.messages, turns: snapshot.turns, activities: snapshot.activities,
      runs: snapshot.runs.map(run => ({ ...run, executionRoot: scope === "worktree"
        ? { kind: "worktree", projectId, worktreeId: "worktree_one" }
        : { kind: "project", projectId: "proj_foreign" } })),
    });
    throw new Error(`Unexpected request: ${url}`);
  });
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));
  expect(result.current.chatProjectId).toBe(projectId);
  expect(result.current.projectSkillRootAvailable).toBe(false);
  await act(async () => {
    expect(await result.current.submitMessage("Read the selected skill.", undefined, {
      instanceId: "codex_fixture", model: "gpt-5.6-sol", interactionMode: "default", permissionMode: "supervised",
      projectSkillProjectId: projectId,
    })).toBe(false);
  });
  expect(fetchFn.mock.calls.some(([url]) => url.includes("/turns"))).toBe(false);
});

it("cleans an attachment uploaded before a project Skill's Chat moved", async () => {
  const chatId = "chat_project_skill";
  let current = { ...record(chatId, "Project chat", 1), projectId: "proj_one" };
  let finishUpload!: (response: Response) => void;
  let uploadedPath: string | null = null;
  const upload = new Promise<Response>(resolve => { finishUpload = resolve; });
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/chats?")) return Response.json({ items: [current] });
    if (url.includes(`/api/chats/${chatId}?`)) return Response.json({ ...detail(chatId, "Project chat"), record: current });
    if (url.includes(`/api/chats/${chatId}/project`) && init?.method === "PATCH") {
      current = { ...record(chatId, "Project chat", 2), projectId: "proj_two" };
      return Response.json(current);
    }
    if (url.includes("/api/files/blob?")) {
      const path = new URL(url).searchParams.get("path");
      if (init?.method === "PUT") { uploadedPath = path; return upload; }
      if (init?.method === "DELETE") return Response.json({ ok: true, path, deleted: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  stubLegacyChatFetch(fetchFn);
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(() => expect(result.current.messages[0]?.content).toBe("Project chat"));
  let submission!: Promise<unknown>;
  act(() => {
    submission = Promise.resolve(result.current.submitMessage("Read the selected skill.", [{
      name: "notes.txt", type: "text/plain", data: "data:text/plain;base64,aGVsbG8=",
    }], {
      instanceId: "pi_default", model: "anthropic:claude-sonnet-5", interactionMode: "default", permissionMode: "supervised",
      projectSkillProjectId: "proj_one",
    }));
  });
  await waitFor(() => expect(uploadedPath).toBeTruthy());
  await act(async () => { expect(await result.current.setChatProject?.("proj_two")).toBe(true); });
  await act(async () => {
    finishUpload(Response.json({ ok: true, path: uploadedPath, size: 5 }));
    expect(await submission).toBe(false);
  });
  expect(fetchFn.mock.calls.some(([url]) => url.includes("/turns"))).toBe(false);
  const deletion = fetchFn.mock.calls.find(([, init]) => init?.method === "DELETE");
  expect(deletion?.[0] && new URL(deletion[0]).searchParams.get("path")).toBe(uploadedPath);
});
it("publishes successful versioned read updates for older paged chats outside navigation", async () => {
  const selected = record("chat_selected", "Selected");
  const old = { ...record("chat_older", "Older"), readState: { unread: true, markedUnread: true, version: 2, readThroughSeq: 0, latestIncomingSeq: 1 } };
  stubLegacyChatFetch(vi.fn(async (url: string) => {
    if (url.includes("/read-state")) return Response.json(old);
    if (url.includes("/api/chats?")) return Response.json({items:[selected]});
    if (url.includes("/api/chats/chat_selected?")) return Response.json(detail("chat_selected","Selected"));
    throw new Error("Unexpected read-state fixture request");
  }));
  const { result } = renderHook(() => useCanonicalChatState());
  await waitFor(()=>expect(result.current.messages).toHaveLength(1));
  await act(async()=>{ expect(await result.current.updateReadState?.("chat_older",{type:"mark_unread"})).toBe(true); });
  expect(result.current.conversations.map(chat=>chat.id)).toEqual(["chat_selected"]);
  expect(result.current.chatReadStateUpdates).toEqual([old]);
});
