import { afterEach, describe, expect, it, vi } from "vitest";
import { EmbedService } from "@desktop/main/embeds/embed-service";
import { EmbedManager, type Bounds } from "@desktop/main/embeds/embed-manager";
import { createBrowserRouter, RouteLimitError, routedPartitionFor } from "@desktop/main/browser-router/router";
import { activeComputerOnly } from "@desktop/main/browser-router/active-computer";
import type { RouteState } from "@desktop/main/browser-router/route-client";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "@desktop/shared/ipc-contract";

vi.mock("electron", () => ({
  net: { request: vi.fn() },
  session: { fromPartition: vi.fn() },
}));

const BOUNDS: Bounds = { x: 0, y: 0, width: 800, height: 600 };

describe("WS-9 C2 routed browser router", () => {
  it("points each computer's own partition at its own proxy, with no DIRECT and loopback not bypassed", async () => {
    const configs: Array<{ partition: string; config: { proxyRules: string; proxyBypassRules?: string } }> = [];
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => "hamed",
      sessionFor: (partition) => ({ setProxy: async (config) => { configs.push({ partition, config }); } }),
      createClient: () => ({ open: vi.fn(), close: vi.fn(), state: () => "idle" }) as never,
      startProxy: async () => ({ port: 51234, username: "matrix", password: "secret", close: async () => {} }),
    });
    const partition = routedPartitionFor("build", "hamed");
    expect(partition).toMatch(/^persist:computer-[0-9a-f]{16}-build$/);
    expect(await router.partitionFor("build")).toBe(partition);
    expect(await router.partitionFor("build")).toBe(partition);
    expect(configs).toEqual([{ partition, config: { proxyRules: "http=127.0.0.1:51234;https=127.0.0.1:51234", proxyBypassRules: "<-loopback>" } }]);
    expect(configs[0]!.config.proxyRules).not.toContain("DIRECT");
    expect(router.credentialFor("127.0.0.1", 51234)).toEqual({ username: "matrix", password: "secret" });
    expect(router.credentialFor("127.0.0.1", 9999)).toBeNull();
    expect(router.credentialFor("proxy.example.com", 51234)).toBeNull();
    expect(() => routedPartitionFor("../browser", "hamed")).toThrow();
    await router.close();
  });

  it("routes a 17th computer by closing the route unused the longest, proxy included", async () => {
    const closedClients: string[] = [];
    const closedProxies: number[] = [];
    let nextPort = 52_000;
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => "hamed",
      sessionFor: () => ({ setProxy: async () => {} }),
      createClient: ({ runtimeSlot }) => ({ open: vi.fn(), close: () => closedClients.push(runtimeSlot), state: () => "routed" }) as never,
      startProxy: async () => {
        const port = nextPort;
        nextPort += 1;
        return { port, username: "matrix", password: "secret", close: async () => { closedProxies.push(port); } };
      },
    });
    for (let index = 0; index < 16; index += 1) await router.partitionFor(`c${index}`);
    // c0 is used again, so c1 is now the computer whose route went unused the longest.
    await router.partitionFor("c0");
    expect(await router.partitionFor("c16")).toBe(routedPartitionFor("c16", "hamed"));
    expect(closedClients).toEqual(["c1"]);
    expect(closedProxies).toEqual([52_001]);
    expect(router.routedPartition("c1")).toBeNull();
    expect(router.credentialFor("127.0.0.1", 52_001)).toBeNull();
    expect(router.routedPartition("c0")).not.toBeNull();
    // Going back to that computer routes it again, in place of the next one unused the longest.
    expect(await router.partitionFor("c1")).toBe(routedPartitionFor("c1", "hamed"));
    expect(closedClients).toEqual(["c1", "c2"]);
    // Two new computers at once each make their own room: never more than 16 routes.
    await Promise.all([router.partitionFor("c17"), router.partitionFor("c18")]);
    expect(closedClients).toEqual(["c1", "c2", "c3", "c4"]);
    expect(nextPort - 52_000 - closedProxies.length).toBe(16);
    await router.close();
  });

  it("gives each account its own partitions, and closes every route on an auth change", async () => {
    let account: string | null = "alice";
    const closed: string[] = [];
    let release!: () => void;
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => account,
      sessionFor: () => ({ setProxy: async () => {} }),
      createClient: ({ runtimeSlot }) => ({ open: vi.fn(), close: () => closed.push(runtimeSlot), state: () => "connected" }) as never,
      startProxy: async () => ({ port: 51234, username: "matrix", password: "secret", close: async () => {} }),
    });
    const alicePrimary = await router.partitionFor("primary");
    expect(router.state("primary")).toBe("connected");
    await router.authChanged();
    expect(closed).toEqual(["primary"]);
    expect(router.state("primary")).toBe("idle");
    account = "bob";
    const bobPrimary = await router.partitionFor("primary");
    expect(bobPrimary).not.toBe(alicePrimary);
    account = null;
    await expect(router.partitionFor("primary")).rejects.toThrow("Signed out");

    // A route still being built when the account changes is thrown away, not handed to the next account.
    account = "bob";
    const slow = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => account,
      sessionFor: () => ({ setProxy: () => new Promise<void>((resolve) => { release = resolve; }) }),
      createClient: ({ runtimeSlot }) => ({ open: vi.fn(), close: () => closed.push(`slow:${runtimeSlot}`), state: () => "connected" }) as never,
      startProxy: async () => ({ port: 51235, username: "matrix", password: "secret", close: async () => {} }),
    });
    const building = slow.partitionFor("build");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await slow.authChanged();
    release();
    await expect(building).rejects.toThrow("Account changed");
    expect(closed).toContain("slow:build");
    expect(slow.state("build")).toBe("idle");
    await router.close();
  });
});

// Detects: a computer's proxy and tunnel staying up after its last routed tab closed, and the
// 16-route cap closing a route whose tabs are still open.
describe("WS-9 C2 routed routes are held by their tabs", () => {
  function fixture(options: { account?: () => string | null; setProxy?: () => Promise<void> } = {}) {
    const closedClients: string[] = [];
    const closedProxies: number[] = [];
    const clientStates = new Map<string, (state: RouteState) => void>();
    const events: Array<{ computerId: string; state: string }> = [];
    let nextPort = 53_000;
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: options.account ?? (() => "hamed"),
      sessionFor: () => ({ setProxy: options.setProxy ?? (async () => {}) }),
      createClient: ({ runtimeSlot, onState }) => {
        clientStates.set(runtimeSlot, onState!);
        return { open: vi.fn(), close: () => closedClients.push(runtimeSlot), state: () => "routed" } as never;
      },
      startProxy: async () => {
        const port = nextPort;
        nextPort += 1;
        return { port, username: "matrix", password: "secret", close: async () => { closedProxies.push(port); } };
      },
      onRouteState: (event) => events.push(event),
    });
    return { router, closedClients, closedProxies, clientStates, events };
  }

  it("closes the proxy and the tunnel when the last tab on a computer lets go, and not before", async () => {
    const { router, closedClients, closedProxies } = fixture();
    const first = await router.acquire("build");
    const second = await router.acquire("build");
    expect(second.partition).toBe(first.partition);
    first.release();
    // Releasing the same tab twice never counts for another tab.
    first.release();
    await vi.waitFor(() => expect(router.routedPartition("build")).not.toBeNull());
    expect(closedClients).toEqual([]);
    second.release();
    await vi.waitFor(() => expect(closedProxies).toEqual([53_000]));
    expect(closedClients).toEqual(["build"]);
    expect(router.routedPartition("build")).toBeNull();
    expect(router.credentialFor("127.0.0.1", 53_000)).toBeNull();
    // The next tab routes that computer afresh.
    const again = await router.acquire("build");
    expect(again.partition).toBe(first.partition);
    expect(router.credentialFor("127.0.0.1", 53_001)).not.toBeNull();
    await router.close();
  });

  it("refuses a 17th computer with a typed error while all 16 have tabs, and closes none of them", async () => {
    const { router, closedClients } = fixture();
    const leases = [];
    for (let index = 0; index < 16; index += 1) leases.push(await router.acquire(`c${index}`));
    await expect(router.acquire("c16")).rejects.toBeInstanceOf(RouteLimitError);
    await expect(router.acquire("c16")).rejects.toMatchObject({ code: "too_many_routes" });
    await expect(router.partitionFor("c16")).rejects.toBeInstanceOf(RouteLimitError);
    expect(closedClients).toEqual([]);
    // Once a computer's last tab is closed there is room.
    leases[3]!.release();
    await vi.waitFor(() => expect(closedClients).toEqual(["c3"]));
    expect((await router.acquire("c16")).partition).toBe(routedPartitionFor("c16", "hamed"));
    expect(closedClients).toEqual(["c3"]);
    await router.close();
  });

  it("makes room only from routes without tabs", async () => {
    const { router, closedClients } = fixture();
    // c0 was only looked up (no tab holds it); the other fifteen have a tab each.
    await router.partitionFor("c0");
    for (let index = 1; index < 16; index += 1) await router.acquire(`c${index}`);
    await router.acquire("c16");
    expect(closedClients).toEqual(["c0"]);
    await expect(router.acquire("c17")).rejects.toBeInstanceOf(RouteLimitError);
    await router.close();
  });

  it("a tab from before an auth change cannot release the route of a tab opened after it", async () => {
    const { router, closedClients } = fixture();
    const before = await router.acquire("build");
    await router.authChanged();
    expect(closedClients).toEqual(["build"]);
    const after = await router.acquire("build");
    before.release();
    expect(router.routedPartition("build")).not.toBeNull();
    expect(closedClients).toEqual(["build"]);
    after.release();
    await vi.waitFor(() => expect(closedClients).toEqual(["build", "build"]));
  });

  it("hands a tab its hold on the route only for the active computer", async () => {
    const { router, closedClients } = fixture();
    const routed = activeComputerOnly(router, () => "build");
    await expect(routed.acquire!("work")).rejects.toThrow(/active computer/);
    expect(router.routedPartition("work")).toBeNull();
    const lease = await routed.acquire!("build");
    lease.release();
    await vi.waitFor(() => expect(closedClients).toEqual(["build"]));
  });

  it("discards a route still being set up when the router closes", async () => {
    let finish!: () => void;
    const { router, closedClients, closedProxies } = fixture({ setProxy: () => new Promise<void>((resolve) => { finish = resolve; }) });
    const building = router.acquire("build");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await router.close();
    finish();
    await expect(building).rejects.toThrow();
    expect(closedClients).toEqual(["build"]);
    expect(closedProxies).toEqual([53_000]);
    expect(router.routedPartition("build")).toBeNull();
  });

  it("reports a route as lost, reconnecting and connected again, per computer", async () => {
    const { router, clientStates, events } = fixture();
    const lease = await router.acquire("build");
    const client = clientStates.get("build")!;
    // The first connect is not a recovery.
    client("connecting");
    client("routed");
    client("route_lost");
    client("connecting");
    client("routed");
    client("route_lost");
    client("connecting");
    client("route_lost");
    expect(events).toEqual([
      { computerId: "build", state: "connected" },
      { computerId: "build", state: "lost" },
      { computerId: "build", state: "reconnecting" },
      { computerId: "build", state: "connected" },
      { computerId: "build", state: "lost" },
      { computerId: "build", state: "reconnecting" },
      { computerId: "build", state: "lost" },
    ]);
    for (const event of events) expect(EVENT_CHANNELS["browser:route-state"].safeParse(event).success).toBe(true);
    expect(EVENT_CHANNELS["browser:route-state"].safeParse({ computerId: "build", state: "idle" }).success).toBe(false);
    expect(EVENT_CHANNELS["browser:route-state"].safeParse({ computerId: "build", state: "lost", extra: 1 }).success).toBe(false);
    // Closing the last tab closes the route quietly: the client going idle is not a lost route.
    lease.release();
    client("idle");
    expect(events).toHaveLength(7);
  });
});

// Detects: Reload (and Retry after a failed load) taking a Browser tab back to the URL it was opened with.
describe("WS-9 Browser reload stays on the page being shown", () => {
  function managerWith(current: () => string | null) {
    const loaded: string[] = [];
    const manager = new EmbedManager({
      allowedOrigins: ["https://gw.test"],
      createView: () => ({
        setBounds: () => {}, setScale: () => {}, attach: () => {}, detach: () => {}, destroy: () => {},
        loadUrl: async (url: string) => { loaded.push(url); },
        currentUrl: current,
      }),
    });
    return { manager, loaded };
  }

  it("reloads the URL the page navigated to, in the same embed", async () => {
    let at: string | null = "https://a.example/";
    const { manager, loaded } = managerWith(() => at);
    const id = manager.open("browser", null, BOUNDS, "https://a.example/", { allowedOrigins: ["https://a.example"], allowPublicNavigation: true });
    at = "https://b.example/article?id=7";
    expect(manager.reload(id)).toBe(true);
    expect(loaded).toEqual(["https://a.example/", "https://b.example/article?id=7"]);
  });

  it("falls back to the opening URL when the page has none, or it is not a web address", async () => {
    let at: string | null = null;
    const { manager, loaded } = managerWith(() => at);
    const id = manager.open("browser", null, BOUNDS, "https://a.example/", { allowedOrigins: ["https://a.example"], allowPublicNavigation: true });
    manager.reload(id);
    at = "chrome-error://chromewebdata/";
    manager.reload(id);
    at = "about:blank";
    manager.reload(id);
    expect(loaded).toEqual(["https://a.example/", "https://a.example/", "https://a.example/", "https://a.example/"]);
  });

  it("keeps reloading other embeds from their launch URL (it carries their session)", async () => {
    const { manager, loaded } = managerWith(() => "https://gw.test/somewhere/else");
    const id = manager.open("hosted-shell", null, BOUNDS, "https://gw.test/");
    manager.reload(id);
    expect(loaded).toEqual(["https://gw.test/", "https://gw.test/"]);
  });
});

// Detects: a Browser that mounts after a route was lost showing no loss bar, because it missed the event.
describe("WS-9 browser:route-states", () => {
  it("answers what each live route last reported, in the event's shape", async () => {
    const clientStates = new Map<string, (state: RouteState) => void>();
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => "hamed",
      sessionFor: () => ({ setProxy: async () => {} }),
      createClient: ({ runtimeSlot, onState }) => { clientStates.set(runtimeSlot, onState!); return { open: vi.fn(), close: vi.fn(), state: () => "routed" } as never; },
      startProxy: async () => ({ port: 54_000, username: "matrix", password: "secret", close: async () => {} }),
    });
    const build = await router.acquire("build");
    await router.acquire("work");
    await router.acquire("idle-one");
    clientStates.get("build")!("routed");
    clientStates.get("build")!("route_lost");
    clientStates.get("work")!("routed");
    // A route that has not connected yet has nothing to report.
    expect(router.routeStates()).toEqual([{ computerId: "build", state: "lost" }, { computerId: "work", state: "connected" }]);
    const response = INVOKE_CHANNELS["browser:route-states"].response;
    expect(response.safeParse({ states: router.routeStates() }).success).toBe(true);
    expect(response.safeParse({ states: [{ computerId: "build", state: "idle" }] }).success).toBe(false);
    expect(INVOKE_CHANNELS["browser:route-states"].request.safeParse({ slot: "build" }).success).toBe(false);
    // A closed route is no longer reported.
    build.release();
    await vi.waitFor(() => expect(router.routeStates()).toEqual([{ computerId: "work", state: "connected" }]));
    await router.close();
  });
});

describe("WS-9 C2 routed browser embeds", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a routed tab holds its computer's route until the embed is disposed, and lets go when it cannot open", async () => {
    const released: string[] = [];
    const acquire = vi.fn(async (slot: string) => ({ partition: `persist:computer-${slot}`, release: () => { released.push(slot); } }));
    const embeds = new EmbedService({
      getWindow: () => null,
      getGatewayOrigin: () => "https://gateway.test",
      getToken: () => "token",
      emitState: vi.fn(),
      routedBrowser: { partitionFor: async () => { throw new Error("tabs must hold a lease"); }, acquire },
    });
    const internals = embeds as unknown as { manager: { open: (...args: unknown[]) => string } };
    const disposers: Array<() => void> = [];
    const open = vi.spyOn(internals.manager, "open").mockImplementation((...args) => {
      const options = args[4] as { id: string; onDispose: () => void };
      disposers.push(options.onDispose);
      return options.id;
    });
    expect((await embeds.open({ kind: "browser", url: "https://example.com", route: "build", bounds: BOUNDS })).state).toBe("loading");
    expect(open).toHaveBeenCalledWith("browser", null, BOUNDS, "https://example.com/", expect.objectContaining({ partition: "persist:computer-build" }));
    expect(released).toEqual([]);
    disposers[0]!();
    expect(released).toEqual(["build"]);

    open.mockImplementation(() => { throw new Error("no window"); });
    expect((await embeds.open({ kind: "browser", url: "https://example.com", route: "work", bounds: BOUNDS })).state).toBe("failed");
    expect(released).toEqual(["build", "work"]);
  });

  function service(partitionFor: (slot: string) => Promise<string>) {
    const embeds = new EmbedService({
      getWindow: () => null,
      getGatewayOrigin: () => "https://gateway.test",
      getToken: () => "token",
      emitState: vi.fn(),
      routedBrowser: { partitionFor },
    });
    const internals = embeds as unknown as { manager: { open: (...args: unknown[]) => string } };
    const open = vi.spyOn(internals.manager, "open").mockImplementation((...args) => (args[4] as { id: string }).id);
    return { embeds, open };
  }

  it("opens a routed tab in the computer's partition, including the computer's localhost", async () => {
    const { embeds, open } = service(async (slot) => `persist:computer-${slot}`);
    const result = await embeds.open({ kind: "browser", url: "http://localhost:5173/recipes", route: "build", bounds: BOUNDS });
    expect(result.state).toBe("loading");
    expect(open).toHaveBeenCalledWith("browser", null, BOUNDS, "http://localhost:5173/recipes", expect.objectContaining({ partition: "persist:computer-build", routedNavigation: true }));
  });

  it("fails instead of going direct when the route cannot be set up, and refuses non-web schemes", async () => {
    const { embeds, open } = service(async () => { throw new Error("route unavailable"); });
    expect((await embeds.open({ kind: "browser", url: "https://example.com", route: "build", bounds: BOUNDS })).state).toBe("failed");
    expect((await embeds.open({ kind: "browser", url: "file:///etc/passwd", route: "build", bounds: BOUNDS })).state).toBe("failed");
    expect(open).not.toHaveBeenCalled();
  });
});

describe("WS-9 C3 routed network log", () => {
  it("keeps the last 500 requests, each marked with the route it went through", async () => {
    const { createNetworkLog, NETWORK_LOG_CAP } = await import("@desktop/main/browser-router/network-log");
    const log = createNetworkLog("build");
    for (let index = 0; index < NETWORK_LOG_CAP + 25; index += 1) log.add({ at: index, method: "GET", url: `https://example.com/${index}`, status: 200 });
    const entries = log.list();
    expect(entries).toHaveLength(NETWORK_LOG_CAP);
    expect(entries[0]!.url).toBe("https://example.com/25");
    expect(entries.every((entry) => entry.via === "build")).toBe(true);
  });

  it("records a routed session's completed and failed requests per computer", async () => {
    const listeners: { done?: (details: never) => void; failed?: (details: never) => void } = {};
    const router = createBrowserRouter({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "token",
      getAccount: () => "hamed",
      sessionFor: () => ({
        setProxy: async () => {},
        webRequest: {
          onCompleted: (listener) => { listeners.done = listener as never; },
          onErrorOccurred: (listener) => { listeners.failed = listener as never; },
        },
      }),
      createClient: () => ({ open: vi.fn(), close: vi.fn(), state: () => "connected" }) as never,
      startProxy: async () => ({ port: 51236, username: "matrix", password: "secret", close: async () => {} }),
    });
    await router.partitionFor("build");
    listeners.done!({ method: "GET", url: "http://localhost:5173/", statusCode: 200, timestamp: 1 } as never);
    listeners.failed!({ method: "GET", url: "http://localhost:5173/x.js", error: "net::ERR_PROXY_CONNECTION_FAILED", timestamp: 2 } as never);
    expect(router.networkLog("build")).toEqual([
      { at: 1, method: "GET", url: "http://localhost:5173/", status: 200, via: "build" },
      { at: 2, method: "GET", url: "http://localhost:5173/x.js", status: null, error: "net::ERR_PROXY_CONNECTION_FAILED", via: "build" },
    ]);
    expect(router.networkLog("other")).toEqual([]);
    await router.close();
  });
});
