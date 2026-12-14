import { ComputerId } from "@mos/contracts";
import { createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";

import { ComputerOverview } from "./screens/computer-overview";
import { WindowShell } from "./shell/window-shell";

const rootRoute = createRootRoute({ component: WindowShell });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/computers/$computerId", params: { computerId: ComputerId.parse("cmp_main") } });
  },
});

const computerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/computers/$computerId",
  params: {
    parse: ({ computerId }) => ({ computerId: ComputerId.parse(computerId) }),
    stringify: ({ computerId }) => ({ computerId }),
  },
  component: ComputerOverview,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, computerRoute]),
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
