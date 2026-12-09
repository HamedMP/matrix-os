import { createHash } from "node:crypto";
import { createRouteClient, type RouteClient, type RouteState } from "./route-client";
import { startRouteProxy, type RouteProxy } from "./proxy-server";
import { createNetworkLog, watchNetwork, type NetworkLog, type NetworkLogEntry, type RoutedWebRequestLike } from "./network-log";

/**
 * Routed browser partitions on Electron (spec 2787 B-2, B-3, C2): one
 * `persist:computer-<slot>` partition per Matrix computer whose every request
 * and DNS lookup goes through that computer's route, via a local proxy that
 * only this partition can authenticate to. This Mac keeps `persist:browser`.
 */

const SAFE_SLOT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_ROUTES = 16;

export interface RoutedSessionLike {
  setProxy(config: { proxyRules: string; proxyBypassRules?: string }): Promise<void>;
  /** C3: request events for the network log (absent in tests that don't need it). */
  webRequest?: RoutedWebRequestLike;
}

export interface BrowserRouterDeps {
  getGatewayOrigin: () => string;
  getToken: () => string | null;
  /** The signed-in account (handle), or null while signed out. Each account gets its own partitions. */
  getAccount: () => string | null;
  sessionFor: (partition: string) => RoutedSessionLike;
  createClient?: typeof createRouteClient;
  startProxy?: typeof startRouteProxy;
  onState?: (slot: string, state: RouteState) => void;
  /** Passed to every route client (see RouteClientDeps.wsToken). */
  wsToken?: () => string | null;
}

interface Route {
  slot: string;
  partition: string;
  client: RouteClient;
  proxy: RouteProxy;
  network: NetworkLog;
  /** A counter value from the last `partitionFor` for this computer; the lowest is closed first when a new computer needs room. */
  lastUsed: number;
}

/**
 * One partition per account and computer: slots such as `primary` repeat across
 * accounts, so the account digest keeps one account's routed cookies away from
 * another's, across restarts too.
 */
export function routedPartitionFor(slot: string, account: string): string {
  if (!SAFE_SLOT.test(slot)) throw new Error("Invalid computer");
  if (!account) throw new Error("Signed out");
  const digest = createHash("sha256").update(account).digest("hex").slice(0, 16);
  return `persist:computer-${digest}-${slot}`;
}

export function createBrowserRouter(deps: BrowserRouterDeps) {
  const createClient = deps.createClient ?? createRouteClient;
  const startProxy = deps.startProxy ?? startRouteProxy;
  const routes = new Map<string, Route>();
  const pending = new Map<string, Promise<Route>>();
  /** Bumped on every auth change; a route built across a change is discarded. */
  let epoch = 0;
  let uses = 0;

  async function shut(route: Route): Promise<void> {
    route.client.close();
    await route.proxy.close();
  }

  /**
   * Routes are never released tab by tab, so the cap is kept by closing the
   * route that went unused the longest (its client and its proxy). Its tabs
   * fail closed, and opening one again routes that computer afresh.
   */
  async function makeRoom(): Promise<void> {
    let oldest: Route | null = null;
    for (const route of routes.values()) if (!oldest || route.lastUsed < oldest.lastUsed) oldest = route;
    // Every slot is a route still being built: nothing can be closed yet.
    if (!oldest) throw new Error("Too many routed computers");
    routes.delete(oldest.partition);
    try {
      await shut(oldest);
    } catch (error: unknown) {
      console.warn("[browser-router] Closing an unused route failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function build(slot: string, partition: string): Promise<Route> {
    const client = createClient({
      getGatewayOrigin: deps.getGatewayOrigin,
      getToken: deps.getToken,
      runtimeSlot: slot,
      onState: (state) => deps.onState?.(slot, state),
      ...(deps.wsToken ? { wsToken: deps.wsToken } : {}),
    });
    const proxy = await startProxy((host, port) => client.open(host, port));
    const network = createNetworkLog(slot);
    try {
      const routed = deps.sessionFor(partition);
      if (routed.webRequest) watchNetwork(routed.webRequest, network);
      // No DIRECT rule and loopback not bypassed: a dead route can only fail, never go direct.
      await routed.setProxy({
        proxyRules: `http=127.0.0.1:${proxy.port};https=127.0.0.1:${proxy.port}`,
        proxyBypassRules: "<-loopback>",
      });
    } catch (error: unknown) {
      await proxy.close();
      client.close();
      throw error;
    }
    return { slot, partition, client, proxy, network, lastUsed: 0 };
  }

  return {
    /** Configures (once) and returns the routed partition for a computer. */
    async partitionFor(slot: string): Promise<string> {
      const partition = routedPartitionFor(slot, deps.getAccount() ?? "");
      const existing = routes.get(partition);
      if (existing) {
        uses += 1;
        existing.lastUsed = uses;
        return existing.partition;
      }
      const startedIn = epoch;
      let building = pending.get(partition);
      if (!building) {
        // At the cap, the least recently used route gives way. It leaves `routes` before
        // anything is awaited, so two new computers at once each close a different one.
        const room = routes.size + pending.size >= MAX_ROUTES ? makeRoom() : Promise.resolve();
        building = room.then(() => build(slot, partition)).finally(() => pending.delete(partition));
        pending.set(partition, building);
      }
      const route = await building;
      if (epoch !== startedIn) {
        // The account changed while this route was being built: it belongs to nobody now.
        await shut(route);
        throw new Error("Account changed");
      }
      uses += 1;
      route.lastUsed = uses;
      routes.set(partition, route);
      return route.partition;
    },
    /** The proxy credential for Electron's `login` event, only for our own listeners. */
    credentialFor(host: string, port: number): { username: string; password: string } | null {
      if (host !== "127.0.0.1") return null;
      for (const route of routes.values()) {
        if (route.proxy.port === port) return { username: route.proxy.username, password: route.proxy.password };
      }
      return null;
    },
    isRoutedPartition(partition: string): boolean {
      return [...routes.values()].some((route) => route.partition === partition);
    },
    /** C3: the computer's recent routed requests (500 at most), each marked with its route. */
    networkLog(slot: string): NetworkLogEntry[] {
      return [...routes.values()].find((route) => route.slot === slot)?.network.list() ?? [];
    },
    /** The partition currently routed for a computer, if any (DevTools looks up its pages). */
    routedPartition(slot: string): string | null {
      return [...routes.values()].find((route) => route.slot === slot)?.partition ?? null;
    },
    state(slot: string): RouteState {
      return [...routes.values()].find((route) => route.slot === slot)?.client.state() ?? "idle";
    },
    async close(): Promise<void> {
      const all = [...routes.values()];
      routes.clear();
      await Promise.all(all.map(shut));
    },
    /**
     * Any auth change (sign-in, sign-out, expiry, switch) closes every route,
     * so no tunnel outlives the token that opened it; a route still being built
     * is discarded. Cookies stay apart because each account has its own partitions.
     */
    async authChanged(): Promise<void> {
      epoch += 1;
      const all = [...routes.values()];
      routes.clear();
      await Promise.all(all.map(shut));
    },
  };
}

export type BrowserRouter = ReturnType<typeof createBrowserRouter>;
