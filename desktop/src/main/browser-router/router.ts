import { createRouteClient, type RouteClient, type RouteState } from "./route-client";
import { startRouteProxy, type RouteProxy } from "./proxy-server";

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
}

export interface BrowserRouterDeps {
  getGatewayOrigin: () => string;
  getToken: () => string | null;
  sessionFor: (partition: string) => RoutedSessionLike;
  createClient?: typeof createRouteClient;
  startProxy?: typeof startRouteProxy;
  onState?: (slot: string, state: RouteState) => void;
}

interface Route {
  slot: string;
  partition: string;
  client: RouteClient;
  proxy: RouteProxy;
}

export function routedPartitionFor(slot: string): string {
  if (!SAFE_SLOT.test(slot)) throw new Error("Invalid computer");
  return `persist:computer-${slot}`;
}

export function createBrowserRouter(deps: BrowserRouterDeps) {
  const createClient = deps.createClient ?? createRouteClient;
  const startProxy = deps.startProxy ?? startRouteProxy;
  const routes = new Map<string, Route>();
  const pending = new Map<string, Promise<Route>>();

  async function build(slot: string): Promise<Route> {
    const partition = routedPartitionFor(slot);
    const client = createClient({
      getGatewayOrigin: deps.getGatewayOrigin,
      getToken: deps.getToken,
      runtimeSlot: slot,
      onState: (state) => deps.onState?.(slot, state),
    });
    const proxy = await startProxy((host, port) => client.open(host, port));
    try {
      // No DIRECT rule and loopback not bypassed: a dead route can only fail, never go direct.
      await deps.sessionFor(partition).setProxy({
        proxyRules: `http=127.0.0.1:${proxy.port};https=127.0.0.1:${proxy.port}`,
        proxyBypassRules: "<-loopback>",
      });
    } catch (error: unknown) {
      await proxy.close();
      client.close();
      throw error;
    }
    return { slot, partition, client, proxy };
  }

  return {
    /** Configures (once) and returns the routed partition for a computer. */
    async partitionFor(slot: string): Promise<string> {
      const existing = routes.get(slot);
      if (existing) return existing.partition;
      if (routes.size + pending.size >= MAX_ROUTES) throw new Error("Too many routed computers");
      let building = pending.get(slot);
      if (!building) {
        building = build(slot).finally(() => pending.delete(slot));
        pending.set(slot, building);
      }
      const route = await building;
      routes.set(slot, route);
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
    state(slot: string): RouteState {
      return routes.get(slot)?.client.state() ?? "idle";
    },
    async close(): Promise<void> {
      const all = [...routes.values()];
      routes.clear();
      await Promise.all(all.map(async (route) => {
        route.client.close();
        await route.proxy.close();
      }));
    },
  };
}

export type BrowserRouter = ReturnType<typeof createBrowserRouter>;
