import { describe, expect, it, vi } from "vitest";
import {
  createCanonicalChatClient,
} from "@desktop/renderer/src/lib/canonical-chat-client";
import type { ApiClient } from "@desktop/renderer/src/lib/api";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { installHeaderInjection } from "@desktop/main/auth/header-injection";
import { AppError } from "@desktop/shared/app-error";

const record = {
  chat: {
    id: "chat_client_test",
    ownerScope: { type: "personal" as const, ownerId: "owner_1" },
    title: "Client test",
    lifecycle: "active" as const,
    attention: "none" as const,
    revision: 0,
    messageCount: 0,
    createdAt: "2026-08-25T12:00:00.000Z",
    updatedAt: "2026-08-25T12:00:00.000Z",
  },
};

function api(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    baseUrl: "https://matrix.test",
    get: vi.fn(async () => ({ items: [record] })),
    post: vi.fn(async () => record),
    getText: vi.fn(),
    getBlob: vi.fn(),
    postBytes: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    putBytes: vi.fn(),
    delete: vi.fn(),
    putText: vi.fn(),
    ...overrides,
  } as ApiClient;
}

describe("canonical Chat client", () => {
  it.each(["account", "runtime"] as const)("keeps approval previews on their original session when switching %s", async change => {
    const original = { authGeneration: 3, runtimeSlot: "computer-a" };
    let current = { ...original };
    let listener!: (details: { url: string; requestHeaders: Record<string, string> }, callback: (decision: { requestHeaders: Record<string, string>; cancel?: boolean }) => void) => void;
    installHeaderInjection({ webRequest: { onBeforeSendHeaders: value => { listener = value; }, onHeadersReceived: () => {} } },
      () => `fixture-owner-${current.authGeneration}`, () => "https://matrix.test", "null", () => current);
    const diff = { path: "settings.ts", truncated: false, hunks: [] };
    const delivered = vi.fn();
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      let decision!: { requestHeaders: Record<string, string>; cancel?: boolean };
      listener({ url, requestHeaders: Object.fromEntries(new Headers(init?.headers)) }, result => { decision = result; });
      if (decision.cancel) throw new DOMException("Canceled", "AbortError");
      delivered(url, decision.requestHeaders);
      return Response.json(diff);
    });
    const transport = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => current.runtimeSlot, fetchFn });
    const client = createCanonicalChatClient(transport, { sideChatSession: original });
    const refs = { chatId: "chat_private", runId: "run_preview", approvalId: "approval_edit" };
    const signal = new AbortController().signal;
    await expect(client.readApprovalDiff!(refs, signal)).resolves.toEqual(diff);
    current = change === "account" ? { ...current, authGeneration: 4 } : { ...current, runtimeSlot: "computer-b" };

    await expect(client.readApprovalDiff!(refs, signal)).rejects.toBeInstanceOf(Error);
    expect(delivered).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("runtime=computer-a"),
      expect.objectContaining({ Authorization: "Bearer fixture-owner-3" }));
  });

  it.each(["same", "account", "runtime"])("keeps a Side chat follow-up on its original session while %s changes during creation", async change => {
    const original = { authGeneration: 3, runtimeSlot: "computer-a" };
    let current = { ...original };
    let listener!: (details: { url: string; requestHeaders: Record<string, string> }, callback: (decision: { requestHeaders: Record<string, string>; cancel?: boolean }) => void) => void;
    installHeaderInjection({ webRequest: { onBeforeSendHeaders: value => { listener = value; }, onHeadersReceived: () => {} } },
      () => `fixture-owner-${current.authGeneration}`, () => "https://matrix.test", "null", () => current);
    const saved = { threadId: `side_${"a".repeat(32)}`, messages: [] };
    let created!: (value: Response) => void;
    const creation = new Promise<Response>(resolve => { created = resolve; });
    const delivered = vi.fn();
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      let decision!: { requestHeaders: Record<string, string>; cancel?: boolean };
      listener({ url, requestHeaders: Object.fromEntries(new Headers(init?.headers)) }, result => { decision = result; });
      if (decision.cancel) throw new DOMException("Canceled", "AbortError");
      if (new URL(url).pathname.endsWith("/turns")) { delivered(url, init?.body, decision.requestHeaders); return Response.json(saved); }
      return creation;
    });
    const transport = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => current.runtimeSlot, fetchFn });
    const client = createCanonicalChatClient(transport, { sideChatSession: original });
    const pending = client.createSideChat("chat_private");
    if (change === "account") current = { ...current, authGeneration: 4 };
    if (change === "runtime") current = { ...current, runtimeSlot: "computer-b" };
    created(Response.json(saved));
    await pending;
    const turn = client.askSideChat("chat_private", { clientRequestId: "req_private", text: "Original owner's private question" });
    if (change === "same") {
      await expect(turn).resolves.toEqual(saved);
      expect(delivered).toHaveBeenCalledWith(expect.stringContaining("runtime=computer-a"), expect.stringContaining("private question"), expect.objectContaining({ Authorization: "Bearer fixture-owner-3" }));
    } else {
      await expect(turn).rejects.toBeInstanceOf(Error);
      expect(delivered).not.toHaveBeenCalled();
    }
  });

  it("rejects an unbound Side chat request before sending any private text", async () => {
    const post = vi.fn(async () => ({ threadId: null, messages: [] }));
    const client = createCanonicalChatClient(api({ post }));
    await expect(client.askSideChat("chat_private", { clientRequestId: "req_unbound", text: "Private question" })).rejects.toBeInstanceOf(Error);
    expect(post).not.toHaveBeenCalled();
  });

  it("sends the saved revision when revoking a scoped Agent resource", async () => {
    const agentId = "bot_savedagent";
    const resourceGrantId = "rgr_" + "a".repeat(32);
    const accountGrantId = "gr_existing_account";
    const revokedAt = "2026-11-26T06:00:00.000Z";
    const remove = vi.fn()
      .mockResolvedValueOnce({ grantId: resourceGrantId, revokedAt })
      .mockResolvedValueOnce({ grantId: accountGrantId, revokedAt });
    const bots = createCanonicalChatClient(api({ delete: remove })).agents.bots!;

    await expect(bots.resourceGrants!.revoke(agentId, resourceGrantId, 3)).resolves.toEqual({ grantId: resourceGrantId, revokedAt });
    await bots.revoke(agentId, accountGrantId);

    expect(remove.mock.calls).toEqual([
      [`/api/chat-agents/${agentId}/resource-grants/${resourceGrantId}`, { baseRevision: 3 }],
      [`/api/chat-agents/${agentId}/grants/${accountGrantId}`],
    ]);
  });

  it("negotiates Schedule origin metadata on reads without retrying a typed transport error", async () => {
    const get = vi.fn().mockResolvedValueOnce({ items: [], pending: [], nextCursor: null })
      .mockRejectedValueOnce(new AppError("unauthorized", { httpStatus: 401 }));
    const client = createCanonicalChatClient(api({ get }));
    await expect(client.agents.bots!.routines!.list({ archived: "true" })).resolves.toMatchObject({ items: [] });
    expect(get).toHaveBeenCalledWith("/api/bot-routines?archived=true",
      expect.objectContaining({ headers: { Accept: "application/json; matrix-routine-origin=1" } }));
    get.mockClear();
    await expect(client.agents.bots!.routines!.list()).rejects.toMatchObject({ status: 401 });
    expect(get).toHaveBeenCalledOnce();
  });
  it("allows the bounded funded observation deadline only for turn admission", async () => {
    const input = { clientRequestId: "req_slow_admission", baseRevision: 0,
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      parts: [{ type: "text" as const, text: "hello" }], interactionMode: "default", permissionMode: "supervised" };
    const post = vi.fn(async () => admissionResponse(input));
    const client = createCanonicalChatClient(api({ post }));
    await client.admitTurn(record.chat.id, input);
    expect(post).toHaveBeenCalledWith(expect.stringContaining("/turns"), input, { timeoutMs: 30_000 });
  });

  it("requests bounded owner-only credential metadata and one value at a time", async () => {
    const occurrence = { id: "cred_00000000000000000000000000000001", messageId: "msg_one", offset: 5, length: 21, revealed: false };
    const get = vi.fn(async (path: string) => path.includes("/value")
      ? { id: "cred_00000000000000000000000000000001", value: "private-test-value", revealed: true }
      : { occurrences: [occurrence] });
    const post = vi.fn(async (path: string) => path.endsWith("/hide")
      ? { id: "cred_00000000000000000000000000000001", revealed: false }
      : { id: "cred_00000000000000000000000000000001", value: "private-test-value", revealed: true });
    const client = createCanonicalChatClient(api({ get, post }));

    expect(await client.getCredentialOccurrences("chat_one", ["msg_one"])).toEqual([occurrence]);
    expect(get).toHaveBeenCalledWith("/api/chats/chat_one/credentials?messageIds=msg_one", expect.objectContaining({ maxBytes: expect.any(Number) }));
    expect(await client.revealCredential("chat_one", "cred_00000000000000000000000000000001")).toBe("private-test-value");
    expect(await client.getRevealedCredential("chat_one", "cred_00000000000000000000000000000001")).toBe("private-test-value");
    await client.hideCredential("chat_one", "cred_00000000000000000000000000000001");
    expect(post).toHaveBeenCalledWith("/api/chats/chat_one/credentials/cred_00000000000000000000000000000001/hide", {}, expect.objectContaining({ maxBytes: expect.any(Number) }));
    await expect(client.getCredentialOccurrences("chat_one", Array.from({ length: 65 }, (_, index) => `msg_${index}`))).rejects.toThrow();
  });

  it("tracks a privacy-safe Chat send funnel without message or identity data", async () => {
    const turnInput = {
      clientRequestId: "req_client_turn_analytics",
      baseRevision: 0,
      parts: [{
        type: "attachment_reference" as const,
        attachmentId: "desktop_upload_analytics",
        kind: "file" as const,
        label: "private-filename.pdf",
      }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
    };
    const trackEvent = vi.fn();
    const client = createCanonicalChatClient(
      api({ post: vi.fn(async () => admissionResponse(turnInput)) }),
      { trackEvent },
    );

    await client.admitTurn(record.chat.id, turnInput, { chatScope: "project" });

    expect(trackEvent).toHaveBeenNthCalledWith(1, {
      name: "desktop_chat_message_send_attempted",
      chatScope: "project",
      hasAttachments: true,
    });
    expect(trackEvent).toHaveBeenNthCalledWith(2, {
      name: "desktop_chat_message_send_succeeded",
      chatScope: "project",
      hasAttachments: true,
      harness: "codex",
      modelProvider: "openai",
      model: "gpt-5.6-sol",
    });
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain("private-filename.pdf");
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain(record.chat.id);
  });

  it("tracks a completed response with routing and length but no response content", async () => {
    const post = vi.fn(async () => record);
    const trackEvent = vi.fn();
    const client = createCanonicalChatClient(api({ post }), { trackEvent });

    await client.acknowledgeCompletion(record.chat.id, "run_client_completed", {
      chatScope: "global",
      harness: "hermes",
      model: "anthropic:claude-opus-5",
      responseCharacterCount: 37,
    });

    expect(trackEvent).toHaveBeenCalledWith({
      name: "desktop_chat_response_completed",
      chatScope: "global",
      harness: "hermes",
      modelProvider: "anthropic",
      model: "anthropic:claude-opus-5",
      responseCharacterCount: 37,
    });
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain("private response");
  });

  it("tracks a coarse Chat send failure and preserves the original error", async () => {
    const turnInput = {
      clientRequestId: "req_client_turn_failure",
      baseRevision: 0,
      parts: [{ type: "text" as const, text: "private message" }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
    };
    const failure = new AppError("offline");
    const trackEvent = vi.fn();
    const client = createCanonicalChatClient(
      api({ post: vi.fn(async () => Promise.reject(failure)) }),
      { trackEvent },
    );

    await expect(client.admitTurn(
      record.chat.id,
      turnInput,
      { chatScope: "global" },
    )).rejects.toBe(failure);
    expect(trackEvent).toHaveBeenNthCalledWith(1, {
      name: "desktop_chat_message_send_attempted",
      chatScope: "global",
      hasAttachments: false,
    });
    expect(trackEvent).toHaveBeenNthCalledWith(2, {
      name: "desktop_chat_message_send_failed",
      chatScope: "global",
      hasAttachments: false,
      failureKind: "network",
    });
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain("private message");
  });

  it("lists Chats through one filtered Gateway endpoint", async () => {
    const get = vi.fn(async () => ({ items: [record], nextCursor: "chatcur_next" }));
    const client = createCanonicalChatClient(api({ get }));

    const page = await client.list({
      limit: 25,
      lifecycle: "active",
      projectId: "project_1",
      cursor: "chatcur_prev",
    });

    expect(get).toHaveBeenCalledWith(
      "/api/chats?limit=25&lifecycle=active&projectId=project_1&cursor=chatcur_prev&readStateVersion=1&importSourceVersion=1",
    );
    expect(page.items[0]?.chat.id).toBe("chat_client_test");
  });

  it("lists Global Chats without mixing in Project-bound Chats", async () => {
    const get = vi.fn(async () => ({ items: [record] }));
    const client = createCanonicalChatClient(api({ get }));

    await client.list({ projectId: null });

    expect(get).toHaveBeenCalledWith("/api/chats?scope=global&readStateVersion=1&importSourceVersion=1");
  });

  it("searches the same Chat identity within Global or Project scope", async () => {
    const get = vi.fn(async () => ({ items: [record] }));
    const client = createCanonicalChatClient(api({ get }));

    await client.search("release plan", { projectId: "project_1", limit: 10 });
    await client.search("release plan", { projectId: null });
    await client.search("release plan", { cursor: "chatcur_next" });

    expect(get).toHaveBeenNthCalledWith(
      1,
      "/api/chats/search?query=release+plan&limit=10&projectId=project_1&readStateVersion=1&importSourceVersion=1",
    );
    expect(get).toHaveBeenNthCalledWith(
      2,
      "/api/chats/search?query=release+plan&scope=global&readStateVersion=1&importSourceVersion=1",
    );
    expect(get).toHaveBeenNthCalledWith(
      3,
      "/api/chats/search?query=release+plan&cursor=chatcur_next&readStateVersion=1&importSourceVersion=1",
    );
  });

  it("creates a Chat without accepting client-owned identity fields", async () => {
    const post = vi.fn(async () => record);
    const client = createCanonicalChatClient(api({ post }));

    await client.create({
      clientRequestId: "req_client_create",
      title: "Client test",
    });

    expect(post).toHaveBeenCalledWith("/api/chats?readStateVersion=1&importSourceVersion=1", {
      clientRequestId: "req_client_create",
      title: "Client test",
    });
    await expect(client.create({
      clientRequestId: "req_client_create",
      title: "Client test",
      ownerScope: { type: "personal", ownerId: "other" },
    } as never)).rejects.toThrow();
  });

  it("moves a Chat between Global and Project scopes through one guarded mutation", async () => {
    const movedRecord = { ...record, projectId: "project_1" };
    const patch = vi.fn(async () => movedRecord);
    const client = createCanonicalChatClient(api({ patch }));

    await expect(client.updateProject(record.chat.id, {
      baseRevision: 0,
      projectId: "project_1",
    })).resolves.toEqual(movedRecord);
    expect(patch).toHaveBeenCalledWith("/api/chats/chat_client_test/project?readStateVersion=1&importSourceVersion=1", {
      baseRevision: 0,
      projectId: "project_1",
    });

    await expect(client.updateProject(record.chat.id, {
      baseRevision: 1,
      projectId: null,
    })).resolves.toEqual(movedRecord);
  });

  it("renames a Chat through the canonical revision-guarded endpoint", async () => {
    const renamed = { ...record, chat: { ...record.chat, title: "Release plan", revision: 1 } };
    const patch = vi.fn(async () => renamed);
    const client = createCanonicalChatClient(api({ patch }));

    await expect(client.updateTitle(record.chat.id, {
      expectedTitleVersion: 0,
      title: "  Release plan  ",
    })).resolves.toEqual(renamed);
    expect(patch).toHaveBeenCalledWith("/api/chats/chat_client_test/title?readStateVersion=1&importSourceVersion=1", {
      expectedTitleVersion: 0,
      title: "Release plan",
    });
  });

  it("updates durable Chat pin state through the owner-scoped endpoint", async () => {
    const pinned = {
      ...record,
      chat: {
        ...record.chat,
        userState: { readThroughSeq: 0, pinned: true, muted: false },
      },
    };
    const patch = vi.fn(async () => pinned);
    const client = createCanonicalChatClient(api({ patch }));

    await expect(client.updateUserState(record.chat.id, { pinned: true })).resolves.toEqual(pinned);
    expect(patch).toHaveBeenCalledWith("/api/chats/chat_client_test/user-state?readStateVersion=1&importSourceVersion=1", { pinned: true });
  });

  it("acknowledges an exact completed Run through the strict canonical path", async () => {
    const acknowledged = {
      ...record,
      latestSuccessfulCompletion: {
        runId: "run_client_completed",
        completedAt: "2026-08-25T12:02:00.000Z",
        unacknowledged: false,
      },
    };
    const post = vi.fn(async () => acknowledged);
    const client = createCanonicalChatClient(api({ post }));
    const { acknowledgeCompletion } = client;
    await expect(acknowledgeCompletion(record.chat.id, "run_client_completed"))
      .resolves.toEqual(acknowledged);
    expect(post).toHaveBeenCalledWith(
      "/api/chats/chat_client_test/runs/run_client_completed/acknowledge?readStateVersion=1&importSourceVersion=1",
      {},
    );
    await expect(acknowledgeCompletion("not-a-chat", "run_client_completed")).rejects.toThrow();
    await expect(acknowledgeCompletion(record.chat.id, "not-a-run")).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("deletes a Chat through the canonical Gateway endpoint", async () => {
    const remove = vi.fn(async () => ({
      chatId: record.chat.id,
      deletedAt: "2026-08-26T12:00:00.000Z",
    }));
    const client = createCanonicalChatClient(api({ delete: remove }));

    await expect(client.delete(record.chat.id, "req_client_delete")).resolves.toEqual({
      chatId: record.chat.id,
      deletedAt: "2026-08-26T12:00:00.000Z",
    });
    expect(remove).toHaveBeenCalledWith(
      "/api/chats/chat_client_test?clientRequestId=req_client_delete&readStateVersion=1&importSourceVersion=1",
    );
  });

  it("uses the guarded archive endpoint with the confirmed revision", async () => {
    const remove = vi.fn(async () => ({ chatId: record.chat.id, deletedAt: "2026-08-26T12:00:00.000Z" }));
    const client = createCanonicalChatClient(api({ delete: remove }));
    await client.delete(record.chat.id, "req_client_archive_delete", 3);
    expect(remove).toHaveBeenCalledWith("/api/chats/chat_client_test/archived?clientRequestId=req_client_archive_delete&baseRevision=3&readStateVersion=1&importSourceVersion=1");
    await expect(client.delete(record.chat.id, "req_invalid", -1)).rejects.toThrow();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("loads a bounded message page and rejects malformed Gateway projections", async () => {
    const get = vi.fn(async () => ({
      record,
      messages: [],
      turns: [],
      runs: [],
      activities: [],
      nextCursor: "chatcur_older",
    }));
    const client = createCanonicalChatClient(api({ get }));

    const detail = await client.getDetail("chat_client_test", {
      limit: 100,
      cursor: "chatcur_current",
    });
    expect(get).toHaveBeenCalledWith(
      "/api/chats/chat_client_test?limit=100&cursor=chatcur_current&messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&importSourceVersion=1",
    );
    expect(detail.nextCursor).toBe("chatcur_older");

    const malformed = createCanonicalChatClient(api({
      get: vi.fn(async () => ({ record: { chat: { id: "leaked" } } })),
    }));
    await expect(malformed.getDetail("chat_client_test")).rejects.toThrow();
  });

  it("sends strict Turn and cancel commands through the shared Gateway client", async () => {
    const turnInput = {
      clientRequestId: "req_client_turn",
      baseRevision: 0,
      parts: [{ type: "text" as const, text: "ship it" }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
    };
    const post = vi.fn(async (path: string) => {
      if (path.includes("/approvals/")) {
        return {
          approvalId: "appr_command",
          decision: "approve_for_session",
          submission: "accepted",
        };
      }
      if (path.split("?")[0]!.endsWith("/cancel")) {
        return {
          run: {
            id: "run_client",
            chatId: record.chat.id,
            turnId: "cturn_client",
            attempt: 1,
            driverKind: "codex",
            instanceId: "codex_default",
            selection: turnInput.selection,
            interactionMode: "default",
            permissionMode: "supervised",
            status: "aborted",
            outcome: "aborted",
            startedAt: "2026-08-26T00:00:00.000Z",
            completedAt: "2026-08-26T00:01:00.000Z",
            historyBoundarySeq: 0,
            capabilitySnapshot,
            createdAt: "2026-08-26T00:00:00.000Z",
            updatedAt: "2026-08-26T00:01:00.000Z",
          },
          cancellation: "aborted",
        };
      }
      if (path.split("?")[0]!.endsWith("/turns/cturn_client/runs")) {
        const admitted = admissionResponse(turnInput);
        return {
          record: admitted.record,
          turn: admitted.turn,
          run: { ...admitted.run, id: "run_client_retry", attempt: 2 },
          admission: "accepted",
        };
      }
      return admissionResponse(turnInput);
    });
    const client = createCanonicalChatClient(api({ post }));

    await client.admitTurn(record.chat.id, turnInput);
    await client.cancelRun(record.chat.id, "run_client", { clientRequestId: "req_client_cancel" });
    await client.retryTurn(record.chat.id, "cturn_client", {
      clientRequestId: "req_client_retry",
      baseRevision: 2,
    });
    await client.submitApproval(record.chat.id, "run_client", "appr_command", {
      clientRequestId: "req_client_approval",
      decision: "approve_for_session",
    });

    expect(post).toHaveBeenNthCalledWith(1, "/api/chats/chat_client_test/turns?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&importSourceVersion=1", turnInput, { timeoutMs: 30_000 });
    expect(post).toHaveBeenNthCalledWith(2, "/api/chats/chat_client_test/runs/run_client/cancel?readStateVersion=1&importSourceVersion=1", {
      clientRequestId: "req_client_cancel",
    });
    expect(post).toHaveBeenNthCalledWith(3, "/api/chats/chat_client_test/turns/cturn_client/runs?readStateVersion=1&importSourceVersion=1", {
      clientRequestId: "req_client_retry",
      baseRevision: 2,
    });
    expect(post).toHaveBeenNthCalledWith(
      4,
      "/api/chats/chat_client_test/runs/run_client/approvals/appr_command?readStateVersion=1&importSourceVersion=1",
      { clientRequestId: "req_client_approval", decision: "approve_for_session" },
    );
  });

  it("sends strict Steer and durable Queue lifecycle commands", async () => {
    const queuedTurn = {
      id: "qturn_client",
      chatId: record.chat.id,
      clientRequestId: "req_client_queue",
      position: 1,
      parts: [{ type: "text" as const, text: "Queue this next" }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
      createdAt: "2026-08-26T00:00:02.000Z",
      updatedAt: "2026-08-26T00:00:02.000Z",
    };
    const steeringMessage = {
      id: "msg_client_steer",
      chatId: record.chat.id,
      seq: 2,
      role: "user" as const,
      state: "committed" as const,
      turnId: "cturn_client",
      runId: "run_client",
      parts: [{ type: "text" as const, text: "Adjust the active run" }],
      createdAt: "2026-08-26T00:00:03.000Z",
    };
    const post = vi.fn(async (path: string) => path.includes("/steer?")
      ? {
          runId: "run_client",
          turnId: "cturn_client",
          message: steeringMessage,
          steering: "accepted" as const,
        }
      : { queuedTurn, queueDepth: 1 });
    const editedQueuedTurn = {
      ...queuedTurn,
      parts: [{ type: "text" as const, text: "Edited queue text" }],
    };
    const patch = vi.fn(async (path: string) => path.split("?")[0]!.endsWith("/order")
      ? { queuedTurns: [queuedTurn] }
      : { queuedTurn: editedQueuedTurn });
    const remove = vi.fn(async () => ({
      queuedTurnId: queuedTurn.id,
      queueDepth: 0,
      cancellation: "cancelled" as const,
    }));
    const queueInput = {
      clientRequestId: "req_client_queue",
      baseRevision: 1,
      parts: queuedTurn.parts,
      selection: queuedTurn.selection,
      interactionMode: queuedTurn.interactionMode,
      permissionMode: queuedTurn.permissionMode,
    };
    const client = createCanonicalChatClient(api({ post, patch, delete: remove }));

    await client.queueTurn(record.chat.id, queueInput);
    await client.steerRun(record.chat.id, "run_client", {
      clientRequestId: "req_client_steer",
      expectedTurnId: "cturn_client",
      parts: steeringMessage.parts,
    });
    await client.reorderQueuedTurns(record.chat.id, {
      clientRequestId: "req_client_reorder",
      baseRevision: 2,
      queuedTurnIds: [queuedTurn.id],
    });
    await client.cancelQueuedTurn(record.chat.id, queuedTurn.id, {
      clientRequestId: "req_client_cancel_queue",
      baseRevision: 3,
    });
    await client.updateQueuedTurn(record.chat.id, queuedTurn.id, {
      clientRequestId: "req_client_edit_queue",
      baseRevision: 4,
      parts: editedQueuedTurn.parts,
    });
    await client.steerQueuedTurn(record.chat.id, "run_client", queuedTurn.id, {
      clientRequestId: "req_client_steer_queue",
      baseRevision: 5,
      expectedTurnId: "cturn_client",
    });

    expect(post).toHaveBeenNthCalledWith(1, "/api/chats/chat_client_test/queued-turns?readStateVersion=1&importSourceVersion=1", queueInput);
    expect(post).toHaveBeenNthCalledWith(2, "/api/chats/chat_client_test/runs/run_client/steer?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&importSourceVersion=1", {
      clientRequestId: "req_client_steer",
      expectedTurnId: "cturn_client",
      parts: steeringMessage.parts,
    });
    expect(patch).toHaveBeenCalledWith("/api/chats/chat_client_test/queued-turns/order?readStateVersion=1&importSourceVersion=1", {
      clientRequestId: "req_client_reorder",
      baseRevision: 2,
      queuedTurnIds: [queuedTurn.id],
    });
    expect(remove).toHaveBeenCalledWith(
      "/api/chats/chat_client_test/queued-turns/qturn_client?readStateVersion=1&importSourceVersion=1",
      { clientRequestId: "req_client_cancel_queue", baseRevision: 3 },
    );
    expect(patch).toHaveBeenNthCalledWith(
      2,
      "/api/chats/chat_client_test/queued-turns/qturn_client?readStateVersion=1&importSourceVersion=1",
      {
        clientRequestId: "req_client_edit_queue",
        baseRevision: 4,
        parts: editedQueuedTurn.parts,
      },
    );
    expect(post).toHaveBeenNthCalledWith(
      3,
      "/api/chats/chat_client_test/runs/run_client/queued-turns/qturn_client/steer?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&importSourceVersion=1",
      {
        clientRequestId: "req_client_steer_queue",
        baseRevision: 5,
        expectedTurnId: "cturn_client",
      },
    );
  });

  it("admits files accepted by the Desktop 10 MiB attachment picker", async () => {
    const turnInput = {
      clientRequestId: "req_client_attachment",
      baseRevision: 0,
      parts: [{
        type: "attachment_reference" as const,
        attachmentId: "desktop_upload_large_file",
        kind: "file" as const,
        label: "research.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6 * 1024 * 1024,
        ownerReference: "temporary/desktop-chat/large-research.pdf",
      }],
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
      interactionMode: "default",
      permissionMode: "supervised",
    };
    const post = vi.fn(async () => admissionResponse(turnInput));
    const client = createCanonicalChatClient(api({ post }));

    await client.admitTurn(record.chat.id, turnInput);

    expect(post).toHaveBeenCalledWith("/api/chats/chat_client_test/turns?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&importSourceVersion=1", turnInput, { timeoutMs: 30_000 });
  });
});

const capabilitySnapshot = {
  revision: "catalog_client",
  rootChat: true,
  attachments: ["file" as const],
  resources: ["file" as const, "folder" as const, "project" as const],
  tools: [],
  approvals: true,
  userInput: true,
  resume: true,
  cancellation: true,
  worktrees: "optional" as const,
  interactionModes: ["default"],
  permissionModes: ["supervised"],
};

function admissionResponse(input: {
  clientRequestId: string;
  selection: { instanceId: string; model: string };
}) {
  const currentRecord = {
    chat: { ...record.chat, revision: 1, messageCount: 1, currentSelection: input.selection },
    providerBinding: { driverKind: "codex", instanceId: "codex_default", lockedAtTurnId: "cturn_client" },
    activeRun: { runId: "run_client", turnId: "cturn_client", status: "accepted" },
  };
  const message = {
    id: "msg_client",
    chatId: record.chat.id,
    seq: 1,
    role: "user",
    state: "committed",
    turnId: "cturn_client",
    parts: [{ type: "text", text: "ship it" }],
    createdAt: "2026-08-26T00:00:00.000Z",
  };
  const turn = {
    id: "cturn_client",
    chatId: record.chat.id,
    clientRequestId: input.clientRequestId,
    baseMessageSeq: 0,
    inputMessageId: message.id,
    status: "accepted",
    createdAt: "2026-08-26T00:00:00.000Z",
    updatedAt: "2026-08-26T00:00:00.000Z",
  };
  return {
    record: currentRecord,
    message,
    turn,
    run: {
      id: "run_client",
      chatId: record.chat.id,
      turnId: turn.id,
      attempt: 1,
      driverKind: "codex",
      instanceId: "codex_default",
      selection: input.selection,
      interactionMode: "default",
      permissionMode: "supervised",
      status: "accepted",
      historyBoundarySeq: 0,
      capabilitySnapshot,
      createdAt: "2026-08-26T00:00:00.000Z",
      updatedAt: "2026-08-26T00:00:00.000Z",
    },
    admission: "accepted",
  };
}

it("refreshes only the rejected route after live provider admission fails and preserves the original error", async () => {
  const { useConnection } = await import("@desktop/renderer/src/stores/connection");
  const before = useConnection.getState().providerCatalogGeneration;
  const failure = new AppError("server", { detail: "provider_unavailable" });
  const client = createCanonicalChatClient(api({ post: vi.fn().mockRejectedValue(failure) }));
  const input = { clientRequestId: "req_rejected", baseRevision: 0,
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
    parts: [{ type: "text" as const, text: "hello" }], interactionMode: "default", permissionMode: "supervised" };
  await expect(client.admitTurn(record.chat.id, input)).rejects.toBe(failure);
  expect(useConnection.getState().providerCatalogGeneration).toBe(before + 1);
  expect(useConnection.getState().providerCatalogAffectedInstanceIds).toEqual(["codex_default"]);
  useConnection.setState(useConnection.getInitialState(), true);
});

it("opts navigation into immutable import source projection, the agent's last reply time and the latest run's failure", async () => {
  const get = vi.fn(async () => ({ version: 1, items: [], truncated: false }));
  await createCanonicalChatClient(api({ get })).navigation!();
  expect(get).toHaveBeenCalledWith("/api/chat-navigation?version=1&limit=100", expect.objectContaining({ headers: { "X-Matrix-Chat-Import-Source": "1", "X-Matrix-Chat-Last-Reply": "1", "X-Matrix-Chat-Failure": "1" } }));
});

it("forwards navigation provenance opt-in through the actual Electron API transport",async()=>{
  const {createApiClient}=await import("@desktop/renderer/src/lib/api");
  const requests:RequestInit[]=[];
  const transport=createApiClient({baseUrl:"http://localhost:4000",getRuntimeSlot:()=>"primary",fetchFn:async(_input,init)=>{
    requests.push(init!);return new Response(JSON.stringify({version:1,items:[],truncated:false}),{headers:{"content-type":"application/json"}});
  }});
  await createCanonicalChatClient(transport).navigation!();
  expect(new Headers(requests[0]?.headers).get("X-Matrix-Chat-Import-Source")).toBe("1");
  expect(new Headers(requests[0]?.headers).get("X-Matrix-Chat-Last-Reply")).toBe("1");
  expect(new Headers(requests[0]?.headers).get("X-Matrix-Chat-Failure")).toBe("1");
  expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
});
