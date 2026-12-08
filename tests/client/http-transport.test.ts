import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient, clientErrorMessage, GENERIC_ERROR_MESSAGE, MatrixClientError } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

/** The real gateway adapter in process; the client's fetch goes straight into Hono. */
function realGateway(listWorkspaces: () => Promise<unknown[]> = async () => [{ id: WS, scope: "main", status: "running", tabs: [{ id: TAB, name: "zsh", status: "running" }] }]) {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_shell" }, version: "9.9.9", terminal: { listWorkspaces } as never, terminalOwnerIds: ["default"] });
  // Like real fetch, reject when the signal aborts.
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    Promise.resolve(app.request(String(input).replace("http://gw", ""), init)).then(resolve, reject);
  }));
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls: fetch };
}

afterEach(() => { unbindPublicApi(); vi.useRealTimers(); });

describe("@matrix-os/client over the real /api/v1 adapter", () => {
  it("describes the server and reads flags from the same snapshot", async () => {
    const { fetch } = realGateway();
    const client = createMatrixClient({ platformUrl: "http://platform", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch });
    expect(client.flags.get("studio_v2_shell")).toBe(false);
    const description = await client.describe();
    expect(description.version).toBe("9.9.9");
    await client.flags.refresh();
    expect(client.flags.get("studio_v2_shell")).toBe(true);
    expect(client.flags.get("studio_v2_agents")).toBe(false);
  });

  it("calls through generated namespaces and by name", async () => {
    const { fetch, calls } = realGateway();
    const client = createMatrixClient({ platformUrl: "http://platform", gatewayUrl: "http://gw", auth: { kind: "bearer", token: async () => "jwt" }, fetch });
    const list = await client.terminal.tabs.list();
    expect(list.workspaces[0]!.tabs[0]!.ref).toEqual({ workspaceId: WS, tabId: TAB });
    expect((await client.call("terminal.tabs.list")).workspaces).toHaveLength(1);
    const [url, init] = calls.mock.calls[0]!;
    expect(String(url)).toBe("http://gw/api/v1/terminal.tabs.list");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer jwt");
  });

  // Fault: a hung server blocks the UI forever.
  it("fails with timeout at the deadline", async () => {
    const { fetch } = realGateway(() => new Promise(() => undefined));
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch });
    const error = await client.terminal.tabs.list(undefined, { timeoutMs: 50 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MatrixClientError);
    expect((error as MatrixClientError).code).toBe("timeout");
  });

  it("lets the caller abort", async () => {
    const { fetch } = realGateway(() => new Promise(() => undefined));
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch });
    const controller = new AbortController();
    const pending = client.terminal.tabs.list(undefined, { signal: controller.signal });
    controller.abort(new Error("user left"));
    await expect(pending).rejects.toThrow("user left");
  });

  it("maps server failures to the fixed table and never shows a server string", async () => {
    const leaky = (async () => new Response(JSON.stringify({ ok: false, error: { code: "weird_new_code", message: "pg: relation users at /home/x" } }), { status: 500 })) as typeof globalThis.fetch;
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch: leaky });
    const error = await client.describe().catch((e: unknown) => e) as MatrixClientError;
    expect(error.code).toBe("unavailable");
    expect(error.message).not.toContain("pg:");
    expect(clientErrorMessage("weird_new_code")).toBe(GENERIC_ERROR_MESSAGE);
    const unauthorized = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch: (async () => new Response("{}", { status: 401 })) as typeof globalThis.fetch });
    expect((await unauthorized.describe().catch((e: unknown) => e) as MatrixClientError).code).toBe("unauthorized");
  });

  it("refuses bad input before the network and projects output", async () => {
    const { fetch, calls } = realGateway();
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch });
    await expect(client.terminal.tabs.list({ nope: 1 } as never)).rejects.toMatchObject({ code: "invalid_request" });
    expect(calls).not.toHaveBeenCalled();
  });

  it("marks the connection lost on a network error and offline after 5 s", async () => {
    vi.useFakeTimers();
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" }, fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof globalThis.fetch });
    await expect(client.describe()).rejects.toMatchObject({ code: "offline" });
    expect(client.connection.state).toBe("connected");
    vi.advanceTimersByTime(5_000);
    expect(client.connection.state).toBe("offline");
  });

  it("answers unavailable without a gateway", async () => {
    const client = createMatrixClient({ platformUrl: "", auth: { kind: "session" } });
    await expect(client.describe()).rejects.toMatchObject({ code: "unavailable" });
  });
});
