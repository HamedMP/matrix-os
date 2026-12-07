import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { createDesktopProviderWorkflowClient, createDesktopMatrixAnthropicClient, loadDesktopAiCreditHistory, openDesktopProviderWorkflowAuthorization } from "../../desktop/src/renderer/src/features/settings/provider-workflow-transport";

it("fences a Matrix API connection response when the selected Computer changes", async () => {
  let current = true;
  const get = vi.fn(async () => { current = false; return {}; });
  const api = { get } as unknown as ApiClient;
  await expect(createDesktopMatrixAnthropicClient(api, () => current).status(new AbortController().signal)).rejects.toThrow();
  expect(get).toHaveBeenCalledWith("/api/ai/matrix-connections/anthropic", expect.objectContaining({ maxBytes: 65536, timeoutMs: 15000 }));
});

describe("Electron provider workflow transport", () => {
  it("preserves only the safe rejection code through the real API client", async () => {
    const api = createApiClient({ baseUrl: "https://matrix.invalid", getRuntimeSlot: () => "primary",
      fetchFn: async () => Response.json({ error: { code: "rejected", message: "private provider text" } }, { status: 400 }) });
    await expect(createDesktopProviderWorkflowClient(api, () => true).submitKey({
      harnessInstanceId: "codex", providerId: "openai", apiKey: "synthetic-key",
    }, new AbortController().signal)).rejects.toMatchObject({ reason: "rejected", message: "Provider action is unavailable." });
    const workspaceApi = createApiClient({ baseUrl: "https://matrix.invalid", getRuntimeSlot: () => "primary",
      fetchFn: async () => Response.json({ error: { code: "key_workspace_required", message: "private provider text" } }, { status: 400 }) });
    await expect(createDesktopProviderWorkflowClient(workspaceApi, () => true).submitKey({
      harnessInstanceId: "claude", providerId: "anthropic", apiKey: "synthetic-key",
    }, new AbortController().signal)).rejects.toMatchObject({ reason: "key_workspace_required" });
  });
  it("preserves owner-only denial without expiring a valid Matrix session", async () => {
    const onUnauthorized = vi.fn();
    const api = createApiClient({ baseUrl: "https://matrix.invalid", getRuntimeSlot: () => "pr-test",
      onUnauthorized, fetchFn: async () => Response.json({ error: { code: "forbidden", message: "private" } }, { status: 403 }) });
    await expect(createDesktopProviderWorkflowClient(api, () => true).capabilities(new AbortController().signal))
      .rejects.toMatchObject({ reason: "forbidden", message: "Provider action is unavailable." });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
  it("allows native credential saving to finish beyond the read timeout", async () => {
    vi.useFakeTimers();
    try {
      const post = vi.fn((_path, _body, options) => new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("Timed out")), options.timeoutMs);
        setTimeout(() => { clearTimeout(deadline); resolve({ verified: true }); }, 20_000);
      }));
      const api = { post } as unknown as ApiClient;
      const outcome = createDesktopProviderWorkflowClient(api, () => true).submitKey({
        harnessInstanceId: "codex", providerId: "openai", apiKey: "synthetic-key",
      }, new AbortController().signal).then(() => true, () => false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await outcome).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it("uses scoped API and rejects results after owner/computer switches", async () => {
    let current = true;
    const get = vi.fn(async () => { current = false; return []; });
    const api = { get } as unknown as ApiClient;
    const signal = new AbortController().signal;
    await expect(createDesktopProviderWorkflowClient(api, () => current).capabilities(signal)).rejects.toThrow();
    expect(get).toHaveBeenCalledWith("/api/ai/provider-settings/workflows/v2/capabilities?includeAntigravity=true", expect.objectContaining({ signal, maxBytes: 65536, timeoutMs: 15000 }));
  });
  it("reads history for the exact runtime and validates the response", async () => {
    const get = vi.fn().mockResolvedValue({ entries: [], nextCursor: null });
    const api = { get, forRuntime: vi.fn().mockReturnValue({ get }) } as unknown as ApiClient;
    const signal = new AbortController().signal;
    expect(await loadDesktopAiCreditHistory({ api, runtimeSlot: "pr-1", cursor: null, signal, isIdentityCurrent: () => true })).toEqual({ entries: [], nextCursor: null });
    expect(api.get).toHaveBeenCalledWith("/billing/ai-credit/history?runtimeSlot=pr-1&limit=20", expect.objectContaining({ signal }));
  });
  it("does not append gateway routing parameters to the strict platform history query", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const query = new URL(url).searchParams;
      if (query.has("runtime")) return Response.json({ error: "Invalid request" }, { status: 400 });
      expect(query.get("runtimeSlot")).toBe("pr-1");
      return Response.json({ entries: [], nextCursor: null });
    });
    const api = createApiClient({ baseUrl: "https://matrix.invalid", getRuntimeSlot: () => "pr-1", fetchFn });
    await expect(loadDesktopAiCreditHistory({ api, runtimeSlot: "pr-1", cursor: null,
      signal: new AbortController().signal, isIdentityCurrent: () => true })).resolves.toEqual({ entries: [], nextCursor: null });
  });
  it("accepts settled Cloudflare model history through the real bounded API client", async () => {
    const page = { entries: [{ occurredAt: "2026-10-01T00:00:00.000Z", kind: "usage",
      amountMicrousd: -111, modelId: "@cf/zai-org/glm-5.3-flash" }], nextCursor: null };
    const api = createApiClient({ baseUrl: "https://matrix.invalid", getRuntimeSlot: () => "primary",
      fetchFn: async () => Response.json(page) });
    await expect(loadDesktopAiCreditHistory({ api, runtimeSlot: "primary", cursor: null,
      signal: new AbortController().signal, isIdentityCurrent: () => true })).resolves.toEqual(page);
  });
  it("will not open an untrusted authorization target", async () => {
    const openExternal = vi.fn();
    expect(await openDesktopProviderWorkflowAuthorization("https://auth.openai.com.evil.example/", openExternal)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    expect(await openDesktopProviderWorkflowAuthorization("https://auth.openai.com/codex/device", openExternal)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
  });
});

it('retains real API session expiry on 401 rather than classifying it as owner denial', async () => {
  const onUnauthorized = vi.fn();
  const api = createApiClient({ baseUrl: 'https://matrix.invalid', getRuntimeSlot: () => 'primary', onUnauthorized, fetchFn: async () => Response.json({ error: { code: 'unauthorized', message: 'private' } }, { status: 401 }) });
  await expect(createDesktopProviderWorkflowClient(api, () => true).capabilities(new AbortController().signal)).rejects.toMatchObject({ reason: 'unauthorized', message: 'Provider action is unavailable.' });
  expect(onUnauthorized).toHaveBeenCalledOnce();
});

it("negotiates legacy discovery only for a real missing V2 endpoint", async () => {
 const urls: string[] = [];
 const api = createApiClient({baseUrl:"https://matrix.invalid", getRuntimeSlot:()=>"primary", fetchFn:async (url:string) => {
   urls.push(new URL(url).pathname);
   return urls.length === 1 ? Response.json({error:{code:"not_found",message:"Not found"}}, {status:404}) : Response.json([]);
 }});
 await expect(createDesktopProviderWorkflowClient(api,()=>true).capabilities(new AbortController().signal)).resolves.toEqual([]);
 expect(urls).toEqual(["/api/ai/provider-settings/workflows/v2/capabilities", "/api/ai/provider-settings/workflows/capabilities"]);
});

it.each(["conflict", "unknown"])("preserves safe connection admission %s without leaking private errors", async code => {
  const client = createDesktopProviderWorkflowClient(createApiClient({baseUrl:"https://matrix.invalid",getRuntimeSlot:()=>"primary",fetchFn:async()=>Response.json({error:{code,message:"private /credential/file"}}, {status:409})}),()=>true);
  await expect(client.start({harnessInstanceId:"claude",kind:"login",method:"browser",idempotencyKey:"fixture"},new AbortController().signal)).rejects.toMatchObject({reason:code === "conflict" ? "conflict" : "unavailable",message:"Provider action is unavailable."});
});
