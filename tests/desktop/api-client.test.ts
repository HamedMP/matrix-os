import { describe, expect, it, vi } from "vitest";
import { buildGatewayUrl, createApiClient } from "@desktop/renderer/src/lib/api";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("buildGatewayUrl", () => {
  it("does not propagate Bot creation reasons on unrelated API paths", async () => {
    const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary",
      fetchFn: vi.fn(async () => jsonResponse(400, { code: "invalid_request", reason: "prompt_too_large", message: "private" })) });
    await expect(api.post("/api/other", {})).rejects.toMatchObject({ httpStatus: 400, reason: undefined });
  });
  // UI review (8f11780da9). Fault: Electron dropped the Store's org refusal details, so a member could
  // not ask the org for the refused release. Other routes never carry a response body on the error.
  it("keeps a Store refusal's JSON body for the Store to validate, and no other route's", async () => {
    const body = { error: "org_approval_required", block: { org: { id: "org_acme", name: "Acme" }, listingId: "abc:garden", versionId: "abc:garden@1.1.0" } };
    // Codex r8 P3: only the fields the Store reads are kept, never the rest of a body.
    const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", fetchFn: vi.fn(async () => jsonResponse(423, { ...body, debug: "internal detail" })) });
    const kept = await api.post("/api/store/installed/garden/update", {}).catch((failure: unknown) => failure as { payload?: unknown; httpStatus?: number });
    expect(kept.httpStatus).toBe(423);
    // Codex r9 (r8 P3-1 partial): only a validated block on a 423 is kept; the code travels as `detail`.
    expect(kept.payload).toEqual({ block: body.block });
    for (const [status, sent] of [[423, { ...body, block: { ...body.block, scopes: ["gmail.send"] } }], [423, { error: "x".repeat(5000) }], [409, body]] as const) {
      const refused = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", fetchFn: vi.fn(async () => jsonResponse(status, sent)) });
      const failure = await refused.post("/api/store/installed/garden/update", {}).catch((caught: unknown) => caught as { payload?: unknown });
      expect(failure.payload).toBeUndefined();
    }
    const other = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", fetchFn: vi.fn(async () => jsonResponse(423, body)) });
    const error = await other.post("/api/other", {}).catch((failure: unknown) => failure as { payload?: unknown });
    expect(error.payload).toBeUndefined();
  });
  it("joins base and path", () => {
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/workspace/projects", "primary")).toBe(
      "https://app.matrix-os.com/api/workspace/projects",
    );
  });

  it("appends runtime only when slot is not primary", () => {
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/apps", "vm-2")).toBe(
      "https://app.matrix-os.com/api/apps?runtime=vm-2",
    );
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/apps", "primary")).toBe(
      "https://app.matrix-os.com/api/apps",
    );
  });

  it("merges runtime with existing query params", () => {
    expect(
      buildGatewayUrl("https://app.matrix-os.com", "/api/projects/x/tasks?limit=50", "vm-2"),
    ).toBe("https://app.matrix-os.com/api/projects/x/tasks?limit=50&runtime=vm-2");
  });

  // Fault: a Preview computer's VPS has no owner approval routes, so external writes could never be decided.
  it("keeps owner approval decisions on the platform session route for Preview computers", () => {
    for (const path of ["/api/mcp-servers/core/external-approvals", "/api/mcp-servers/core/external-approvals/11111111-1111-4111-8111-111111111111"]) {
      expect(buildGatewayUrl("https://app.matrix-os.com", path, "pr-1871")).toBe(`https://app.matrix-os.com${path}`);
      expect(buildGatewayUrl("https://app.matrix-os.com", path, "primary")).toBe(`https://app.matrix-os.com${path}`);
    }
  });

  it("routes Preview Custom MCP requests through the selected VPS", () => {
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/mcp-servers", "pr-1871")).toBe(
      "https://app.matrix-os.com/vm/pr-1871/api/mcp-servers",
    );
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/mcp-servers/abc/discover", "pr-1871")).toBe(
      "https://app.matrix-os.com/vm/pr-1871/api/mcp-servers/abc/discover",
    );
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/mcp-servers/catalog?department=engineering", "pr-1871")).toBe(
      "https://app.matrix-os.com/vm/pr-1871/api/mcp-servers/catalog?department=engineering",
    );
    expect(buildGatewayUrl("https://app.matrix-os.com", "/api/apps", "pr-1871")).toBe(
      "https://app.matrix-os.com/api/apps?runtime=pr-1871",
    );
  });
});

describe("createApiClient", () => {
  it("sends a bounded text range to the pinned Preview runtime", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("first part", { status: 206 }));
    const client = createApiClient({ baseUrl: "https://app.matrix-os.com", getRuntimeSlot: () => "primary", fetchFn }).forRuntime("pr-2047");
    await expect(client.getText("/api/file-preview/content?kind=project", { maxBytes: 65536, headers: { Range: "bytes=0-65535" } })).resolves.toBe("first part");
    expect(fetchFn).toHaveBeenCalledWith("https://app.matrix-os.com/api/file-preview/content?kind=project&runtime=pr-2047", expect.objectContaining({ headers: { Range: "bytes=0-65535" }, signal: expect.any(AbortSignal) }));
  });
  it.each([undefined, 128])("accepts 204 deletion without parsing JSON (maxBytes=%s)", async (maxBytes) => {
    const response = new Response(null, { status: 204 });
    const json = vi.spyOn(response, "json");
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com", getRuntimeSlot: () => "pr-1760",
      fetchFn: vi.fn().mockResolvedValue(response),
    });
    await expect(client.delete<void>("/api/terminal/workspaces/test/tabs/test", {}, { maxBytes })).resolves.toBeUndefined();
    expect(json).not.toHaveBeenCalled();
  });

  it("opens an authenticated runtime stream without consuming its response body", async () => {
    const response = new Response("data: {}\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
    const fetchFn = vi.fn().mockResolvedValue(response);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const caller = new AbortController();
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => "computer-b",
      fetchFn,
    });

    const opened = await client.openStream("/api/chats/events", {
      accept: "text/event-stream",
      headers: { "last-event-id": "12" },
      signal: caller.signal,
      timeoutMs: 300_000,
    });

    expect(opened).toBe(response);
    expect(opened.bodyUsed).toBe(false);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/chats/events?fundingVersion=1&runtime=computer-b",
      expect.objectContaining({
        method: "GET",
        headers: { accept: "text/event-stream", "last-event-id": "12", "X-Matrix-Chat-Metadata": "1" },
      }),
    );
    expect(timeout).toHaveBeenCalledWith(300_000);
    caller.abort();
    expect((fetchFn.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("can pin requests to the original runtime", async () => {
    let runtimeSlot = "computer-a";
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => runtimeSlot,
      fetchFn,
    });
    const pinned = client.forRuntime(runtimeSlot);

    runtimeSlot = "computer-b";
    await pinned.post("/api/bridge/query", { action: "update" });

    expect(fetchFn).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/bridge/query?runtime=computer-a",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("copies the original account/runtime fence before later selection changes", async () => {
    const scope = { authGeneration: 3, runtimeSlot: "computer-a" };
    let selectedRuntime = scope.runtimeSlot;
    const fetchFn = vi.fn(async () => Response.json({ ok: true }));
    const client = createApiClient({ baseUrl: "https://app.matrix-os.com", getRuntimeSlot: () => selectedRuntime, fetchFn });
    const original = client.forSession(scope);
    selectedRuntime = "computer-b";
    scope.runtimeSlot = selectedRuntime;
    scope.authGeneration = 4;
    await original.post("/api/chats/chat_private/side-chat/turns", { text: "Original question" });
    expect(fetchFn).toHaveBeenCalledWith(expect.stringContaining("runtime=computer-a"), expect.objectContaining({
      headers: expect.objectContaining({ "X-Matrix-Session": '[3,"computer-a"]' }), redirect: "error",
    }));
  });

  it("fetches and parses JSON with a timeout signal", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { projects: [{ slug: "matrix-os" }] }));
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    const data = await client.get<{ projects: Array<{ slug: string }> }>("/api/workspace/projects");
    expect(data.projects[0]!.slug).toBe("matrix-os");
    const [, init] = fetchFn.mock.calls[0]!;
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("composes a caller cancellation signal with the mandatory timeout", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const caller = new AbortController();
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });

    await client.get("/api/apps", { signal: caller.signal });

    const [, init] = fetchFn.mock.calls[0]!;
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    caller.abort();
    expect((init as RequestInit).signal!.aborted).toBe(true);
  });

  it("rejects JSON responses that exceed the configured byte limit", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { value: "x".repeat(128) }));
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });

    await expect(client.get("/api/ai/provider-settings", { maxBytes: 32 }))
      .rejects.toMatchObject({ category: "server" });
  });

  it("maps 401 to unauthorized AppError", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "unauthorized" });
  });

  it("invokes onUnauthorized exactly once on a 401, before throwing", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
      onUnauthorized,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "unauthorized" });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it("does not invoke onUnauthorized for non-401 errors", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
      onUnauthorized,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "server" });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("maps network failure to offline", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "offline" });
  });

  it("maps timeout aborts to timeout", async () => {
    const fetchFn = vi
      .fn()
      .mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "timeout" });
  });

  it.each([
    [new TypeError("connection interrupted"), undefined, "offline"],
    [new DOMException("timed out", "TimeoutError"), 256, "timeout"],
  ] as const)("preserves the transport category when an accepted JSON body fails (%s)", async (error, maxBytes, category) => {
    const response = new Response(new ReadableStream<Uint8Array>({
      start: controller => controller.enqueue(new TextEncoder().encode('{"ok":')),
      pull: controller => controller.error(error),
    }));
    const client = createApiClient({ baseUrl: "https://x.test", getRuntimeSlot: () => "primary",
      fetchFn: vi.fn(async () => response) });

    await expect(client.get("/api/apps", { maxBytes })).rejects.toMatchObject({ category, httpStatus: undefined });
  });

  it("keeps a malformed completed JSON response classified as a server error", async () => {
    const client = createApiClient({ baseUrl: "https://x.test", getRuntimeSlot: () => "primary",
      fetchFn: vi.fn(async () => new Response('{"ok":')) });

    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "server", httpStatus: undefined });
  });

  it("sends JSON bodies on post/patch and parses responses", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { id: "t1", title: "Fix" }));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "vm-2",
      fetchFn,
    });
    await client.post("/api/projects/p/tasks", { title: "Fix" });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://x.test/api/projects/p/tasks?runtime=vm-2");
    expect((init as RequestInit).method).toBe("POST");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ title: "Fix" });
  });

  it("honors a bounded per-request timeout override", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });

    await client.post("/api/projects/clone", { url: "https://github.com/owner/repo" }, { timeoutMs: 310_000 });

    expect(timeout).toHaveBeenCalledWith(310_000);
  });

  it("honors a bounded timeout override for PUT mutations", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });

    await client.put("/api/settings/agent", { runtime: "openclaw" }, { timeoutMs: 90_000 });

    expect(timeout).toHaveBeenCalledWith(90_000);
  });

  it("uploads binary blobs with caller headers and a bounded timeout", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(201, {
      terminalPath: "/home/matrix/home/projects/paste.png",
    }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "vm-2",
      fetchFn,
    });
    const image = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

    await client.postBytes(
      "/api/terminal/workspaces/tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tabs/tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/paste-assets",
      image,
      { "Content-Type": "image/png", "X-Matrix-Filename": "shot.png" },
      { timeoutMs: 30_000 },
    );

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://x.test/api/terminal/workspaces/tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tabs/tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/paste-assets?runtime=vm-2");
    expect(init).toMatchObject({ method: "POST", body: image });
    expect((init as RequestInit).headers).toEqual({
      "Content-Type": "image/png",
      "X-Matrix-Filename": "shot.png",
    });
    expect(timeout).toHaveBeenCalledWith(30_000);
  });

  it("uploads file blobs with PUT without JSON encoding", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, {
      ok: true,
      path: "projects/demo/readme.txt",
      size: 5,
    }));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    const file = new Blob(["hello"], { type: "text/plain" });

    await client.putBytes("/api/files/blob?path=projects%2Fdemo%2Freadme.txt", file, {
      "Content-Type": "text/plain",
    });

    const [, init] = fetchFn.mock.calls[0]!;
    expect(init).toMatchObject({ method: "PUT", body: file });
    expect((init as RequestInit).headers).toEqual({ "Content-Type": "text/plain" });
  });

  it("treats non-JSON success bodies as server errors", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("<html>", { status: 200 }));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(client.get("/api/apps")).rejects.toMatchObject({ category: "server" });
  });

  it("fetches binary blobs through the authenticated client with a timeout signal", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }));
    const client = createApiClient({
      baseUrl: "https://app.matrix-os.com",
      getRuntimeSlot: () => "vm-2",
      fetchFn,
    });
    const blob = await client.getBlob("/api/files/blob?path=hero.png");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBe(3);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://app.matrix-os.com/api/files/blob?path=hero.png&runtime=vm-2");
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("maps blob 401s to unauthorized without leaking bytes", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(client.getBlob("/api/files/blob?path=hero.png")).rejects.toMatchObject({
      category: "unauthorized",
    });
  });

  it("fails closed when a bounded blob response exceeds the byte cap", async () => {
    // The stat that sized the file can be stale by the time the blob is read;
    // the cap must apply to the bytes actually fetched.
    const fetchFn = vi.fn().mockResolvedValue(new Response(new Uint8Array(64), { status: 200 }));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(
      client.getBlob("/api/files/blob?path=hero.png", { maxBytes: 16 }),
    ).rejects.toMatchObject({ message: "file_too_large" });
  });

  it("returns bounded text within the byte cap and rejects beyond it", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response("small body", { status: 200 }))
      .mockResolvedValueOnce(new Response("x".repeat(64), { status: 200 }));
    const client = createApiClient({
      baseUrl: "https://x.test",
      getRuntimeSlot: () => "primary",
      fetchFn,
    });
    await expect(
      client.getText("/api/files/blob?path=notes.md", { maxBytes: 1024 }),
    ).resolves.toBe("small body");
    await expect(
      client.getText("/api/files/blob?path=notes.md", { maxBytes: 16 }),
    ).rejects.toMatchObject({ message: "file_too_large" });
  });
});

describe("fetchGateway", () => {
  it("routes a gateway URL to the bound computer and hands back the raw response", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(409, { error: { code: "task_revision_conflict" } }));
    const api = createApiClient({ baseUrl: "https://matrix.test/", getRuntimeSlot: () => "primary", fetchFn }).forRuntime("vm-2");

    const response = await api.fetchGateway("https://matrix.test/api/projects/alpha/tasks?limit=100", { method: "GET" });

    expect(response.status).toBe(409);
    expect(fetchFn).toHaveBeenCalledWith("https://matrix.test/api/projects/alpha/tasks?limit=100&runtime=vm-2", { method: "GET" });
  });

  // Fault detected: a board move queued behind a pending save went out without the session fence after
  // a computer switch, so Electron attached the newly selected computer's token and the move landed there.
  it("keeps a session-bound client's requests fenced to the captured computer", async () => {
    let selectedRuntime = "computer-a";
    const fetchFn = vi.fn(async () => jsonResponse(200, {}));
    const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => selectedRuntime, fetchFn })
      .forSession({ authGeneration: 3, runtimeSlot: "computer-a" });
    selectedRuntime = "computer-b";

    await api.fetchGateway("https://matrix.test/api/projects/alpha/tasks/t1/move", { method: "POST", headers: { "content-type": "application/json" } });

    expect(fetchFn).toHaveBeenCalledWith("https://matrix.test/api/projects/alpha/tasks/t1/move?runtime=computer-a", expect.objectContaining({
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json", "X-Matrix-Session": '[3,"computer-a"]' },
    }));
  });

  it("reports an expired session on 401", async () => {
    const onUnauthorized = vi.fn();
    const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", onUnauthorized,
      fetchFn: vi.fn(async () => jsonResponse(401, {})) });

    expect((await api.fetchGateway("https://matrix.test/api/projects/alpha/tasks")).status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("refuses URLs outside the gateway", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, {}));
    const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", fetchFn });

    await expect(api.fetchGateway("https://matrix.test.evil.example/api/x")).rejects.toBeInstanceOf(TypeError);
    await expect(api.fetchGateway("https://other.test/api/x")).rejects.toBeInstanceOf(TypeError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
