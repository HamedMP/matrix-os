import { describe, expect, it, vi } from "vitest";
import { installTerminalWindowAuth, resolveRuntimeTarget } from "@desktop/main/terminal-window/gateway-auth";

const GATEWAY = "https://app.matrix-os.com";

describe("resolveRuntimeTarget", () => {
  it("reads the computer from the runtime query, defaulting to the primary computer", () => {
    expect(resolveRuntimeTarget(`${GATEWAY}/api/terminal/workspaces?runtime=review`, GATEWAY)).toBe("review");
    expect(resolveRuntimeTarget(`${GATEWAY}/api/terminal/workspaces`, GATEWAY)).toBe("primary");
    expect(resolveRuntimeTarget("wss://app.matrix-os.com/ws/terminal/tab?workspaceId=a&runtime=review", GATEWAY)).toBe("review");
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/pr-42/api/mcp-servers`, GATEWAY)).toBe("pr-42");
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/pr-42/api/mcp-servers?runtime=pr-42`, GATEWAY)).toBe("pr-42");
  });

  it("gives no target when the path and the query name different computers, or the path names no known one", () => {
    // A request routed by its path must never carry the bearer its query asked for.
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/pr-42/api/x?runtime=review`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/pr-42/api/x?runtime=primary`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/someone/api/x`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/vm`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/vm/pr-0/api/x`, GATEWAY)).toBeNull();
  });

  it("fails closed for other origins, malformed or ambiguous targets", () => {
    expect(resolveRuntimeTarget("https://evil.example/api?runtime=review", GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget("https://app.matrix-os.com.evil.example/api", GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget("http://app.matrix-os.com/api", GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/api?runtime=review&runtime=primary`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/api?runtime=../x`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/api?runtime=`, GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget("not a url", GATEWAY)).toBeNull();
    expect(resolveRuntimeTarget(`${GATEWAY}/api`, null)).toBeNull();
  });
});

type Sent = { requestHeaders?: Record<string, string>; cancel?: boolean };

function setup(tokens: Record<string, string | "unavailable">, accountToken: string | null = null) {
  type BeforeSend = (details: { id: number; url: string; method?: string; requestHeaders: Record<string, string> }, callback: (response: Sent) => void) => void;
  type Completed = (details: { id: number; url: string; statusCode: number }) => void;
  type Failed = (details: { id: number }) => void;
  let beforeSend!: BeforeSend;
  let completed!: Completed;
  let failed!: Failed;
  let nextId = 1;
  const session = { webRequest: {
    onBeforeSendHeaders: (listener: BeforeSend) => { beforeSend = listener; },
    onCompleted: (listener: Completed) => { completed = listener; },
    onErrorOccurred: (listener: Failed) => { failed = listener; },
  } };
  const broker = {
    credential: vi.fn(async (slot: string) => {
      const found = tokens[slot];
      if (found === undefined) return { token: null, reason: "denied" as const };
      return found === "unavailable" ? { token: null, reason: "unavailable" as const } : { token: found };
    }),
    unauthorized: vi.fn(),
    confirmed: vi.fn(),
  };
  const installed = installTerminalWindowAuth(session, { broker, getGatewayOrigin: () => GATEWAY, accountToken: () => accountToken });
  let lastId = 0;
  const sendRaw = (url: string, requestHeaders: Record<string, string> = {}, method = "GET") =>
    new Promise<Sent>((resolve) => { lastId = nextId++; beforeSend({ id: lastId, url, method, requestHeaders }, resolve); });
  const send = async (url: string, requestHeaders: Record<string, string> = {}, method = "GET") => (await sendRaw(url, requestHeaders, method)).requestHeaders ?? {};
  /** Sends a request and returns its id, for tests that finish requests out of order. */
  const start = async (url: string) => { await sendRaw(url); return lastId; };
  return { broker, installed, send, sendRaw, start, tokens,
    complete: (url: string, statusCode: number, id = lastId) => completed({ id, url, statusCode }),
    fail: (id: number) => failed({ id }) };
}

describe("Terminal window gateway authentication", () => {
  it("attaches the bearer of the computer the request targets", async () => {
    const { send } = setup({ primary: "primary-token", review: "review-token" });
    expect((await send(`${GATEWAY}/api/terminal/workspaces?runtime=review`)).Authorization).toBe("Bearer review-token");
    expect((await send(`${GATEWAY}/api/terminal/workspaces`)).Authorization).toBe("Bearer primary-token");
  });

  it("names the gateway as the Origin of its terminal WebSockets, never another host's", async () => {
    const { send } = setup({ primary: "primary-token" });
    expect(await send("wss://app.matrix-os.com/ws/terminal/herdr?id=t1", { Origin: "null" }))
      .toEqual({ Authorization: "Bearer primary-token", Origin: GATEWAY });
    expect((await send(`${GATEWAY}/api/terminal/workspaces`, { Origin: "null" })).Origin).toBe("null");
    expect((await send("wss://evil.example/ws?runtime=primary", { Origin: "null" })).Origin).toBe("null");
    // Its writes too: the private gateway refuses a foreign Origin on state-changing requests.
    expect((await send(`${GATEWAY}/api/terminal/workspaces`, { Origin: "null" }, "POST")).Origin).toBe(GATEWAY);
    expect((await send("https://evil.example/api/x?runtime=primary", { Origin: "null" }, "DELETE")).Origin).toBe("null");
  });

  it("attaches no bearer and removes a renderer-supplied one when the target is unknown or foreign", async () => {
    const { broker, send } = setup({ primary: "primary-token" });
    const spoofed = { Authorization: "Bearer renderer-supplied", authorization: "Bearer lower" };
    for (const url of [
      `${GATEWAY}/api/terminal/workspaces?runtime=not-mine`,
      `${GATEWAY}/api?runtime=review&runtime=primary`,
    ]) {
      const headers = await send(url, { ...spoofed });
      expect(headers.Authorization).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
    }
    const foreign = await send("https://evil.example/collect?runtime=primary", {});
    expect(foreign.Authorization).toBeUndefined();
    expect(broker.credential).not.toHaveBeenCalledWith(expect.stringContaining("evil"));
    expect(broker.credential).toHaveBeenCalledTimes(1);
  });

  it("fails the request, instead of sending it bare, when a bearer cannot be fetched right now", async () => {
    // Sent without a bearer it would earn a 401 and tell the owner to sign in again.
    const { broker, sendRaw } = setup({ review: "unavailable" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await sendRaw(`${GATEWAY}/api/x?runtime=review`, { Authorization: "Bearer renderer-supplied" })).toEqual({ cancel: true });
    broker.credential.mockRejectedValueOnce(new Error("boom"));
    expect(await sendRaw(`${GATEWAY}/api/x?runtime=review`)).toEqual({ cancel: true });
  });

  it("reports 401s and successes for the token it attached", async () => {
    const { broker, send, complete } = setup({ review: "review-token" });
    const url = `${GATEWAY}/api/terminal/workspaces?runtime=review`;
    await send(url);
    complete(url, 401);
    expect(broker.unauthorized).toHaveBeenCalledWith("review", "review-token");
    await send(url);
    complete(url, 200);
    expect(broker.confirmed).toHaveBeenCalledWith("review");
    complete("https://evil.example/x?runtime=review", 401);
    expect(broker.unauthorized).toHaveBeenCalledTimes(1);
  });

  it("charges a late 401 to the token that request carried, not to its replacement", async () => {
    const { broker, start, tokens, complete, fail } = setup({ review: "token-a" });
    const url = `${GATEWAY}/api/terminal/workspaces?runtime=review`;
    const first = await start(url);
    const second = await start(url);
    complete(url, 401, first);
    tokens.review = "token-b";
    const third = await start(url);
    // The second request was also sent with token A; its refusal says nothing about B.
    complete(url, 401, second);
    expect(broker.unauthorized.mock.calls).toEqual([["review", "token-a"], ["review", "token-a"]]);
    complete(url, 200, third);
    expect(broker.confirmed).toHaveBeenCalledWith("review");
    // A finished or failed request is forgotten: a repeated completion reports nothing more.
    complete(url, 401, third);
    const dropped = await start(url);
    fail(dropped);
    complete(url, 401, dropped);
    expect(broker.unauthorized).toHaveBeenCalledTimes(2);
  });

  it("counts an accepted terminal WebSocket as success and forgets attached bearers on sign-out", async () => {
    const { broker, installed, send, complete } = setup({ review: "review-token" });
    const socket = "wss://app.matrix-os.com/ws/terminal/tab?runtime=review";
    await send(socket);
    complete(socket, 101);
    expect(broker.confirmed).toHaveBeenCalledWith("review");
    installed.clear();
    complete(socket, 401);
    expect(broker.unauthorized).not.toHaveBeenCalled();
  });
});

describe("Terminal window team collaboration authentication (spec 2710)", () => {
  it("signs platform collaboration and organization requests as the account, never with a computer bearer", async () => {
    const { broker, send } = setup({ primary: "primary-token" }, "account-token");
    expect((await send(`${GATEWAY}/api/collaboration/shared?limit=50`)).Authorization).toBe("Bearer account-token");
    expect((await send(`${GATEWAY}/api/collaboration/connections`)).Authorization).toBe("Bearer account-token");
    expect((await send(`${GATEWAY}/api/organizations/org_team/members`)).Authorization).toBe("Bearer account-token");
    expect(broker.credential).not.toHaveBeenCalled();
    // Terminal routes keep the computer bearer.
    expect((await send(`${GATEWAY}/api/terminal/workspaces`)).Authorization).toBe("Bearer primary-token");
  });

  it("sends a collaboration request with no bearer when signed out, and never to another origin", async () => {
    const { send } = setup({ primary: "primary-token" }, null);
    expect((await send(`${GATEWAY}/api/collaboration/shared`, { Authorization: "Bearer forged" })).Authorization).toBeUndefined();
    const other = setup({ primary: "primary-token" }, "account-token");
    expect((await other.send("https://evil.example/api/collaboration/shared")).Authorization).toBeUndefined();
    expect((await other.send(`${GATEWAY}/api/collaboration/shared?runtime=review`)).Authorization).toBeUndefined();
  });
});
