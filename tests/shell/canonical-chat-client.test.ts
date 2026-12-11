import { describe, expect, it, vi } from "vitest";
import {
  createCanonicalShellChatClient,
  canonicalShellChatFailureMessage,
  isDefinitiveCanonicalChatRejection,
  projectCanonicalMessages,
} from "../../shell/src/lib/canonical-chat-client.js";

const record = {
  chat: {
    id: "chat_shell_test",
    ownerScope: { type: "personal" as const, ownerId: "owner_shell" },
    title: "Shell chat",
    lifecycle: "active" as const,
    attention: "none" as const,
    revision: 0,
    messageCount: 0,
    createdAt: "2026-08-31T00:00:00.000Z",
    updatedAt: "2026-08-31T00:00:00.000Z",
  },
};

describe("canonical shell Chat client", () => {
  const laptop = {
    gatewayUrl: "https://matrix.test/vm/owner-shell/~runtime/owned-02c10001",
  } as const;
  const bind = (fetchFn: typeof fetch, signal: AbortSignal) => ({
    signal,
    requestChat: (path: string, init: RequestInit) => fetchFn(laptop.gatewayUrl + path, init),
  });

  it("keeps canonical create and resumed SSE on the verified gateway binding", async () => {
    const lifetime = new AbortController();
    const caller = new AbortController();
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(record, { status: 201 }))
      .mockResolvedValueOnce(new Response("data: {}\n\n"));
    const client = createCanonicalShellChatClient({ binding: bind(fetchFn, lifetime.signal) });

    await expect(client.create({ clientRequestId: "req_laptop", title: "Laptop draft" })).resolves.toEqual(record);
    await client.openEventStream({ cursor: 9, signal: caller.signal });

    const [[createUrl, createInit], [streamUrl, streamInit]] = fetchFn.mock.calls;
    expect(new URL(String(createUrl)).pathname).toBe("/vm/owner-shell/~runtime/owned-02c10001/api/chats");
    expect(JSON.parse(String(createInit?.body))).toMatchObject({ clientRequestId: "req_laptop" });
    expect(new URL(String(streamUrl)).pathname).toBe("/vm/owner-shell/~runtime/owned-02c10001/api/chats/events");
    expect(new Headers(streamInit?.headers).get("last-event-id")).toBe("9");
    lifetime.abort();
    expect(streamInit?.signal?.aborted).toBe(true);
  });

  it("refuses new writes and late replies after the bound Chat computer retires", async () => {
    const lifetime = new AbortController();
    const lateRead = Promise.withResolvers<Response>();
    const fetchFn = vi.fn<typeof fetch>().mockReturnValueOnce(lateRead.promise).mockResolvedValueOnce(Response.json(record));
    const client = createCanonicalShellChatClient({ binding: bind(fetchFn, lifetime.signal) });

    const pending = client.list();
    expect(fetchFn).toHaveBeenCalledOnce();
    lifetime.abort();
    await expect(client.create({ clientRequestId: "req_retired", title: "Stale draft" })).rejects.toMatchObject({ name: "AbortError" });
    lateRead.resolve(Response.json({ items: [], nextCursor: null }));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("searches the selected computer with the project and its own continuation cursor", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ items: [record], nextCursor: "chatcur_next" }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    const client = createCanonicalShellChatClient({ binding: bind(fetchFn, new AbortController().signal) });
    const first = await client.search("  reconnect  ", { projectId: "project_checkout_a" });
    await client.search("reconnect", { projectId: "project_checkout_a", cursor: first.nextCursor });

    const [initial, continued] = fetchFn.mock.calls.map(([url]) => new URL(String(url)));
    expect(initial?.pathname).toBe("/vm/owner-shell/~runtime/owned-02c10001/api/chats/search");
    expect(initial?.searchParams.get("query")).toBe("reconnect");
    expect(initial?.searchParams.get("projectId")).toBe("project_checkout_a");
    expect(continued?.searchParams.get("projectId")).toBe("project_checkout_a");
    expect(continued?.searchParams.get("cursor")).toBe("chatcur_next");
  });

  it("negotiates Schedule origin metadata without changing the legacy URL or retrying errors", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ items: [], pending: [], nextCursor: null }))
      .mockResolvedValueOnce(Response.json({ code: "invalid_request" }, { status: 400 }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    await expect(client.agents.bots!.routines!.list({ archived: "true" })).resolves.toMatchObject({ items: [] });
    expect(fetchFn).toHaveBeenCalledWith("https://matrix.test/api/bot-routines?archived=true",
      expect.objectContaining({ headers: { Accept: "application/json; matrix-routine-origin=1" } }));
    fetchFn.mockClear();
    await expect(client.agents.bots!.routines!.list()).rejects.toMatchObject({ status: 400 });
    expect(fetchFn).toHaveBeenCalledOnce();
  });
  it("does not propagate Bot creation reasons on ordinary Chat paths", async () => {
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test",
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ code: "invalid_request", reason: "unsupported_skill" }),
        { status: 400, headers: { "content-type": "application/json" } })) });
    await expect(client.list()).rejects.toMatchObject({ status: 400, reason: undefined });
  });
  it("opens the canonical HTTP event stream with lifecycle cancellation and resume cursor", async () => {
    const response = new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } });
    const fetchFn = vi.fn(async () => response);
    const caller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    const opened = await client.openEventStream({ cursor: 12, signal: caller.signal });

    expect(opened).toBe(response);
    expect(opened.bodyUsed).toBe(false);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/chats/events?messageVersion=2&inputVersion=1&commandPreviewVersion=1&assistantTextVersion=1&questionDescriptionVersion=1&routineReceiptVersion=1&readStateVersion=1&eventVersion=2&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({
        method: "GET",
        headers: { Accept: "text/event-stream", "Last-Event-ID": "12", "X-Matrix-Chat-Protocol": "2", "X-Matrix-Chat-Metadata": "1" },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(timeout).toHaveBeenCalledWith(5 * 60 * 1000);
    caller.abort();
    expect((fetchFn.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it.each([
    ["provider_unavailable", "Connection unavailable. Check Agents & providers."],
    ["model_unavailable", "The selected model is unavailable. Choose another model."],
    ["chat_conflict", "This Chat changed before the message was sent. Refresh and try again."],
    ["authorization_failed", "You do not have permission to send this message."],
    ["capability_mismatch", "The selected provider does not support one of the requested options or attachments."],
    ["toString", "Message could not be sent. Try again."],
    ["unknown", "Message could not be sent. Try again."],
  ])("maps only local safe copy for %s and preserves definitive rejection", async (code, message) => {
    const client = createCanonicalShellChatClient({ gatewayUrl: "", fetchFn: vi.fn(async () => Response.json({
      error: { code, safeMessage: "Anthropic /private/token API key database failure", retryable: false },
    }, { status: 409 })) });
    const error = await client.list().catch((caught: unknown) => caught);
    expect(isDefinitiveCanonicalChatRejection(error)).toBe(true);
    expect(canonicalShellChatFailureMessage(error)).toBe(message);
    expect(String(error)).not.toContain("/private/token");
  });
  it.each(["not json", '{"error":"upstream details"}', '{"error":{"code":42}}'])("keeps malformed error payloads generic", async (body) => {
    const client = createCanonicalShellChatClient({ gatewayUrl: "", fetchFn: vi.fn(async () => new Response(body, { status: 403 })) });
    const error = await client.list().catch((caught: unknown) => caught);
    expect(isDefinitiveCanonicalChatRejection(error)).toBe(true);
    expect(canonicalShellChatFailureMessage(error)).toBe("Message could not be sent. Try again.");
  });
  it("cancels oversized error bodies and retains rejection status", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(4097))); }, cancel,
    });
    const client = createCanonicalShellChatClient({ gatewayUrl: "", fetchFn: vi.fn(async () => new Response(stream, { status: 400 })) });
    const error = await client.list().catch((caught: unknown) => caught);
    expect(cancel).toHaveBeenCalledOnce();
    expect(isDefinitiveCanonicalChatRejection(error)).toBe(true);
    expect(canonicalShellChatFailureMessage(error)).toBe("Message could not be sent. Try again.");
  });
  it("lists and creates global Chats through the canonical routes with strict responses", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/chats?") && !init?.method) return Response.json({ items: [record] });
      expect(JSON.parse(String(init?.body))).toEqual({
        clientRequestId: "req_shell_create",
        title: "Shell chat",
        currentSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" },
      });
      return Response.json(record, { status: 201 });
    });
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    await expect(client.list()).resolves.toEqual({ items: [record] });
    await expect(client.create({
      clientRequestId: "req_shell_create",
      title: "Shell chat",
      currentSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" },
    })).resolves.toEqual(record);
    expect(fetchFn).toHaveBeenNthCalledWith(
      1,
      "https://matrix.test/api/chats?limit=100&scope=global&readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      "https://matrix.test/api/chats?readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({ method: "POST", headers: { "content-type": "application/json", "X-Matrix-Chat-Metadata": "1" } }),
    );
  });

  it("lists archived Chats across project and global scopes", async () => {
    const fetchFn = vi.fn(async () => Response.json({ items: [record] }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    await client.list({ lifecycle: "archived", limit: 50 });
    const url = new URL(String(fetchFn.mock.calls[0]?.[0]));
    expect(url.searchParams.get("lifecycle")).toBe("archived");
    expect(url.searchParams.has("scope")).toBe(false);
  });
  it("renames a Chat through the canonical revision-guarded endpoint", async () => {
    const renamed = { ...record, chat: { ...record.chat, title: "Release plan", revision: 1 } };
    const fetchFn = vi.fn(async () => Response.json(renamed));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    await expect(client.updateTitle("chat_shell_test", {
      expectedTitleVersion: 0,
      title: "Release plan",
    })).resolves.toEqual(renamed);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/chats/chat_shell_test/title?readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({
        method: "PATCH",
        headers: { "content-type": "application/json", "X-Matrix-Chat-Metadata": "1" },
        body: JSON.stringify({ expectedTitleVersion: 0, title: "Release plan" }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("deletes a Chat through the canonical idempotent endpoint", async () => {
    const fetchFn = vi.fn(async () => Response.json({ chatId: "chat_shell_test", deletedAt: "2026-08-31T00:00:01.000Z" }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    await expect(client.delete("chat_shell_test", "req_delete_1")).resolves.toEqual({
      chatId: "chat_shell_test",
      deletedAt: "2026-08-31T00:00:01.000Z",
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/chats/chat_shell_test?clientRequestId=req_delete_1&readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({ method: "DELETE", signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects a delete response for a different Chat", async () => {
    const fetchFn = vi.fn(async () => Response.json({ chatId: "chat_other", deletedAt: "2026-08-31T00:00:01.000Z" }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    await expect(client.delete("chat_shell_test", "req_delete_1")).rejects.toThrow();
  });

  it("sends archive deletion to the guarded route and never falls back on an older gateway", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 404 }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    await expect(client.delete("chat_shell_test", "req_archive_delete", 3)).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/chats/chat_shell_test/archived?clientRequestId=req_archive_delete&baseRevision=3&readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("projects canonical parts without exposing raw structured payloads", () => {
    expect(projectCanonicalMessages([{
      id: "msg_shell_user", chatId: "chat_shell_test", seq: 1, role: "user", state: "committed",
      parts: [{ type: "text", text: "Hello" }], createdAt: "2026-08-31T00:00:00.000Z",
    }, {
      id: "msg_shell_tool", chatId: "chat_shell_test", seq: 2, role: "tool", state: "committed",
      parts: [{ type: "tool_request", toolCallId: "tool_1", name: "bash", label: "Run command" }],
      createdAt: "2026-08-31T00:00:01.000Z",
    }])).toEqual([
      expect.objectContaining({ id: "msg_shell_user", role: "user", content: "Hello" }),
      expect.objectContaining({ id: "msg_shell_tool", role: "system", content: "Using Run command...", tool: "bash" }),
    ]);
  });

  it("keeps attachment-only messages without synthesizing a duplicate text bubble", () => {
    const projected = projectCanonicalMessages([{
      id: "msg_image", chatId: "chat_shell_test", seq: 1, role: "assistant", state: "committed",
      parts: [{
        type: "attachment_reference", attachmentId: "image", kind: "image", label: "image.png",
        ownerReference: "temporary/image.png", resource: { kind: "home", path: "temporary/image.png" },
      }],
      createdAt: "2026-08-31T00:00:00.000Z",
    }]);
    expect(projected).toHaveLength(1);
    expect(projected[0]?.content).toBe("");
    expect(projected[0]).toMatchObject({
      role: "assistant",
      attachments: [{
        label: "image.png",
        kind: "image",
        src: "/api/file-previews/content?kind=home&path=temporary%2Fimage.png",
      }],
    });
  });

  it("projects pending approvals and submits a bounded canonical decision", async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => Response.json({
      approvalId: "approval_1", decision: "approve", submission: "accepted",
    }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    const projected = projectCanonicalMessages([{
      id: "msg_approval", chatId: "chat_shell_test", seq: 2, role: "system", state: "committed",
      runId: "run_shell", parts: [{
        type: "approval_request", approvalId: "approval_1", title: "Run command",
        description: "Allow this command?", risk: "medium", allowedDecisions: ["approve", "decline"],
      }], createdAt: "2026-08-31T00:00:02.000Z",
    }]);

    expect(projected[0]?.metadata?.canonicalApproval).toEqual({
      runId: "run_shell", approvalId: "approval_1", title: "Run command", description: "Allow this command?",
      risk: "medium", allowedDecisions: ["approve", "decline"], pending: true,
    });
    await client.submitApproval("chat_shell_test", "run_shell", "approval_1", "approve", "req_shell_approval");
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/chats/chat_shell_test/runs/run_shell/approvals/approval_1?readStateVersion=1&fundingVersion=1&importSourceVersion=1",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ clientRequestId: "req_shell_approval", decision: "approve" }) }),
    );
  });

  it("forwards the displayed action digest in an approval submission", async () => {
    const actionDigest = "b".repeat(64);
    const fetchFn = vi.fn(async () => Response.json({ approvalId: "approval_1", decision: "approve", submission: "accepted" }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    const projected = projectCanonicalMessages([{ id: "msg_approval", chatId: "chat_shell_test", seq: 2,
      role: "system", state: "committed", runId: "run_shell", parts: [{ type: "approval_request",
        approvalId: "approval_1", title: "List files", description: "List up to three files", risk: "low",
        allowedDecisions: ["approve", "decline"], actionDigest,
      }], createdAt: "2026-08-31T00:00:02.000Z" }]);
    expect(projected[0]?.metadata?.canonicalApproval).toMatchObject({ actionDigest });
    await client.submitApproval("chat_shell_test", "run_shell", "approval_1", "approve", "req_shell_digest", actionDigest);
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toMatchObject({ actionDigest });
  });

  it("resolves approvals by run and approval id instead of approval id alone", () => {
    const projected = projectCanonicalMessages([{
      id: "msg_request_a", chatId: "chat_shell_test", seq: 1, role: "system", state: "committed",
      runId: "run_a", parts: [{
        type: "approval_request", approvalId: "approval_reused", title: "Run A command",
        description: "Allow A?", risk: "medium", allowedDecisions: ["approve", "decline"],
      }], createdAt: "2026-08-31T00:00:01.000Z",
    }, {
      id: "msg_request_b", chatId: "chat_shell_test", seq: 2, role: "system", state: "committed",
      runId: "run_b", parts: [{
        type: "approval_request", approvalId: "approval_reused", title: "Run B command",
        description: "Allow B?", risk: "medium", allowedDecisions: ["approve", "decline"],
      }], createdAt: "2026-08-31T00:00:02.000Z",
    }, {
      id: "msg_result_a", chatId: "chat_shell_test", seq: 3, role: "system", state: "committed",
      runId: "run_a", parts: [{
        type: "approval_result", approvalId: "approval_reused", decision: "approve",
      }], createdAt: "2026-08-31T00:00:03.000Z",
    }]);

    expect(projected.find((message) => message.id === "msg_request_a")
      ?.metadata?.canonicalApproval?.pending).toBe(false);
    expect(projected.find((message) => message.id === "msg_request_b")
      ?.metadata?.canonicalApproval?.pending).toBe(true);
  });

  it("uploads bounded web attachments and returns canonical owner references", async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe("PUT");
      expect(init?.body).toBeInstanceOf(Blob);
      return Response.json({ ok: true, path: "temporary/desktop-chat/stable-notes.txt", size: 5 });
    });
    const client = createCanonicalShellChatClient({
      gatewayUrl: "https://matrix.test",
      fetchFn,
      createId: () => "stable",
    });

    await expect(client.uploadAttachment({
      name: "notes.txt",
      type: "text/plain",
      data: "data:text/plain;base64,aGVsbG8=",
    })).resolves.toEqual({
      type: "attachment_reference",
      attachmentId: "shell_upload_stable",
      kind: "file",
      label: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
      ownerReference: "temporary/desktop-chat/stable-notes.txt",
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/files/blob?path=temporary%2Fdesktop-chat%2Fstable-notes.txt",
      expect.objectContaining({
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("cleans a temporary upload through the scoped blob deletion route", async () => {
    const fetchFn = vi.fn(async () => Response.json({
      ok: true,
      path: "temporary/desktop-chat/stable-notes.txt",
      deleted: true,
    }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

    await expect(client.deleteAttachment("temporary/desktop-chat/stable-notes.txt")).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledWith(
      "https://matrix.test/api/files/blob?path=temporary%2Fdesktop-chat%2Fstable-notes.txt",
      expect.objectContaining({ method: "DELETE", signal: expect.any(AbortSignal) }),
    );
    await expect(client.deleteAttachment("projects/private.txt")).rejects.toThrow("InvalidAttachmentReference");
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("reads an older detail page only with a well-formed cursor", async () => {
    const fetchFn = vi.fn(async () => Response.json({}));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
    await expect(client.detail("chat_shell_test", "chatcur_older")).rejects.toThrow();
    expect(new URL(String(fetchFn.mock.calls[0]?.[0])).searchParams.get("cursor")).toBe("chatcur_older");
    await expect(client.detail("chat_shell_test", "x&limit=9999")).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledOnce();
  });
});

it("opts navigation into immutable import source projection, the agent's last reply time and the latest run's failure", async () => {
  const fetchFn = vi.fn(async () => Response.json({ version: 1, items: [], truncated: false }));
  await createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn }).navigation!();
  expect(fetchFn).toHaveBeenCalledWith("https://matrix.test/api/chat-navigation?version=1&limit=100", expect.objectContaining({ headers: { "X-Matrix-Chat-Import-Source": "1", "X-Matrix-Chat-Last-Reply": "1", "X-Matrix-Chat-Failure": "1" } }));
});

it("preserves the separate owner browser intent in canonical approval submissions", async () => {
  const fetchFn = vi.fn(async () => Response.json({ approvalId: "approval_1", decision: "approve", submission: "accepted" }));
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
  const browser = { kind: "shared_chrome" as const, decision: "allow_in_chat" as const, leaseEpoch: "178ca19d-9760-4e67-a221-62bedf393b90", challengeRevision: 0, scopeVersion: 1 as const };
  await client.submitApproval("chat_shell_test", "run_shell", "approval_1", "approve", "req_browser", "b".repeat(64), browser);
  expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toMatchObject({ browserApproval: browser });
});

it("steers a queued turn into the active run through the canonical steer route", async () => {
  const steered = {
    runId: "run_shell_steer",
    turnId: "cturn_shell_steer",
    message: {
      id: "msg_shell_steer", chatId: "chat_shell_test", seq: 2, role: "user", state: "committed",
      turnId: "cturn_shell_steer", runId: "run_shell_steer",
      parts: [{ type: "text", text: "Use the second plan" }],
      createdAt: "2026-08-31T00:00:02.000Z",
    },
    steering: "accepted",
  };
  const fetchFn = vi.fn(async () => Response.json(steered));
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

  await expect(client.steerQueuedTurn("chat_shell_test", "run_shell_steer", "qturn_shell_1", {
    clientRequestId: "req_steer_1", baseRevision: 4, expectedTurnId: "cturn_shell_steer",
  })).resolves.toMatchObject({ steering: "accepted", message: { id: "msg_shell_steer" } });
  const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toContain("https://matrix.test/api/chats/chat_shell_test/runs/run_shell_steer/queued-turns/qturn_shell_1/steer?messageVersion=2");
  expect(init).toMatchObject({ method: "POST", signal: expect.any(AbortSignal) });
  expect(JSON.parse(String(init.body))).toEqual({ clientRequestId: "req_steer_1", baseRevision: 4, expectedTurnId: "cturn_shell_steer" });
});

it("rejects unsafe ids before building the steer route", async () => {
  const fetchFn = vi.fn(async () => Response.json({}));
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

  await expect(client.steerQueuedTurn("chat_shell_test", "run_shell_steer", "../qturn", {
    clientRequestId: "req_steer_1", baseRevision: 4, expectedTurnId: "cturn_shell_steer",
  })).rejects.toThrow();
  expect(fetchFn).not.toHaveBeenCalled();
});

it("moves a Chat to a project with the Chat's revision guard", async () => {
  const fetchFn = vi.fn(async () => Response.json({ ...record, projectId: "proj_first" }));
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });

  await expect(client.updateProject("chat_shell_test", { baseRevision: 3, projectId: "proj_first" }))
    .resolves.toMatchObject({ projectId: "proj_first" });
  const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toMatch(/^https:\/\/matrix\.test\/api\/chats\/chat_shell_test\/project(\?|$)/);
  expect(init).toMatchObject({ method: "PATCH", signal: expect.any(AbortSignal) });
  expect(JSON.parse(String(init.body))).toEqual({ baseRevision: 3, projectId: "proj_first" });
});

it("rejects an unsafe Chat id before building the project route", async () => {
  const fetchFn = vi.fn(async () => Response.json({}));
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test", fetchFn });
  await expect(client.updateProject("../chat", { baseRevision: 0, projectId: null })).rejects.toThrow();
  expect(fetchFn).not.toHaveBeenCalled();
});
it("pins a chat through the validated owner user-state route", async () => {
 const fetchFn=vi.fn(async()=>Response.json(record));
 const client=createCanonicalShellChatClient({gatewayUrl:"https://matrix.test",fetchFn});
 await client.updateUserState(record.chat.id,{pinned:true});
 const [url,init]=fetchFn.mock.calls[0] as unknown as [string,RequestInit];
 expect(url).toContain(`/api/chats/${record.chat.id}/user-state`);
 expect(init.method).toBe("PATCH");expect(JSON.parse(init.body as string)).toEqual({pinned:true});
});
