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
  /** What a tab shows about its route: told when a route connects, is lost, or tries again after a loss. */
  onRouteState?: (event: BrowserRouteStateEvent) => void;
}

/** `computerId` is the computer's runtime slot, the value `browser:network-log` takes. */
export interface BrowserRouteStateEvent {
  computerId: string;
  state: "connected" | "reconnecting" | "lost";
}

/** A tab's hold on its computer's route. The route closes when its last holder lets go. */
export interface RouteLease {
  partition: string;
  /** Lets go, once; further calls do nothing. */
  release(): void;
}

/** All 16 routes belong to computers with open tabs: another computer cannot be routed until one frees up. */
export class RouteLimitError extends Error {
  readonly code = "too_many_routes";
  constructor() {
    super("Too many routed computers");
    this.name = "RouteLimitError";
  }
}

interface Route {
  slot: string;
  partition: string;
  client: RouteClient;
  proxy: RouteProxy;
  network: NetworkLog;
  /** A counter value from the last use of this computer's route; the lowest route nobody holds is closed first when a new computer needs room. */
  lastUsed: number;
  /** Tabs (mounted or parked) holding this route. */
  holders: number;
  /** Set once the route was taken out of service; its leases then release nothing. */
  closed: boolean;
  /** The last state reported for this route; null until it first connects or fails. */
  told: BrowserRouteStateEvent["state"] | null;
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

  /**
   * Takes a route out of service: out of the table at once, then its tunnel
   * (which also abandons a connect still in flight) and its proxy.
   */
  async function retire(route: Route): Promise<void> {
    if (route.closed) return;
    route.closed = true;
    if (routes.get(route.partition) === route) routes.delete(route.partition);
    route.client.close();
    await route.proxy.close();
  }

  /**
   * At the cap, the route unused the longest among those no tab holds gives way.
   * A route with tabs is never closed for room: when every route is held (or
   * still being set up) the new computer is refused with `RouteLimitError`.
   */
  function makeRoom(): Promise<void> {
    let oldest: Route | null = null;
    for (const route of routes.values()) {
      if (route.holders === 0 && (!oldest || route.lastUsed < oldest.lastUsed)) oldest = route;
    }
    if (!oldest) throw new RouteLimitError();
    return retire(oldest).catch((error: unknown) => {
      console.warn("[browser-router] Closing an unused route failed:", error instanceof Error ? error.name : "UnknownError");
    });
  }

  async function build(slot: string, partition: string): Promise<Route> {
    // What the tabs were last told about this route; a first connect is not a recovery.
    let told: BrowserRouteStateEvent["state"] | null = null;
    let built: Route | null = null;
    const tell = (state: BrowserRouteStateEvent["state"]) => {
      if (told === state) return;
      told = state;
      if (built) built.told = state;
      deps.onRouteState?.({ computerId: slot, state });
    };
    const client = createClient({
      getGatewayOrigin: deps.getGatewayOrigin,
      getToken: deps.getToken,
      runtimeSlot: slot,
      onState: (state) => {
        deps.onState?.(slot, state);
        // A route closed on purpose (last tab gone, sign-out) goes idle quietly.
        if (built?.closed || state === "idle") return;
        if (state === "routed") tell("connected");
        else if (state === "route_lost") tell("lost");
        else if (told === "lost") tell("reconnecting");
      },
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
    built = { slot, partition, client, proxy, network, lastUsed: 0, holders: 0, closed: false, told };
    return built;
  }

  /** The computer's route, set up once however many callers ask at the same time. */
  async function routeFor(slot: string): Promise<Route> {
    const partition = routedPartitionFor(slot, deps.getAccount() ?? "");
    let route = routes.get(partition);
    if (!route) {
      let building = pending.get(partition);
      if (!building) {
        const startedIn = epoch;
        // At the cap, a route nobody holds gives way. It leaves `routes` before anything
        // is awaited, so two new computers at once each close a different one.
        const room = routes.size + pending.size >= MAX_ROUTES ? makeRoom() : Promise.resolve();
        building = room.then(() => build(slot, partition)).then(async (fresh) => {
          if (epoch !== startedIn) {
            // The account changed, or the router closed, while this route was being set up: it belongs to nobody.
            await retire(fresh);
            throw new Error("Account changed");
          }
          routes.set(partition, fresh);
          return fresh;
        }).finally(() => pending.delete(partition));
        pending.set(partition, building);
      }
      route = await building;
    }
    uses += 1;
    route.lastUsed = uses;
    return route;
  }

  return {
    /**
     * Configures (once) and returns the routed partition for a computer, without
     * holding its route: a tab takes `acquire` instead, so the route lives as long as it does.
     */
    async partitionFor(slot: string): Promise<string> {
      return (await routeFor(slot)).partition;
    },
    /**
     * A tab's hold on its computer's route, for as long as the tab exists (shown or
     * parked). When the last holder releases, the route's proxy and tunnel close,
     * and a connect still in flight is abandoned.
     */
    async acquire(slot: string): Promise<RouteLease> {
      let route = await routeFor(slot);
      // Another computer may have taken this route's place between its setup and this turn.
      if (route.closed) route = await routeFor(slot);
      if (route.closed) throw new Error("Route closed");
      const held = route;
      held.holders += 1;
      let released = false;
      return {
        partition: held.partition,
        release: () => {
          if (released) return;
          released = true;
          // A route already taken out of service (sign-out, router closed) has nothing left to release.
          if (held.closed) return;
          held.holders -= 1;
          if (held.holders > 0) return;
          void retire(held).catch((error: unknown) => {
            console.warn("[browser-router] Closing a released route failed:", error instanceof Error ? error.name : "UnknownError");
          });
        },
      };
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
    /**
     * What every live route last reported, in the `browser:route-state` shape: a Browser
     * that mounts (or comes back from being parked) after an event reads this instead.
     */
    routeStates(): BrowserRouteStateEvent[] {
      return [...routes.values()].flatMap((route) => route.told ? [{ computerId: route.slot, state: route.told }] : []);
    },
    state(slot: string): RouteState {
      return [...routes.values()].find((route) => route.slot === slot)?.client.state() ?? "idle";
    },
    async close(): Promise<void> {
      // A route still being set up is discarded when it finishes.
      epoch += 1;
      await Promise.all([...routes.values()].map(retire));
    },
    /**
     * Any auth change (sign-in, sign-out, expiry, switch) closes every route,
     * so no tunnel outlives the token that opened it; a route still being built
     * is discarded. Cookies stay apart because each account has its own partitions.
     */
    async authChanged(): Promise<void> {
      epoch += 1;
      await Promise.all([...routes.values()].map(retire));
    },
  };
}

export type BrowserRouter = ReturnType<typeof createBrowserRouter>;
