import { ComputerId } from "@mos/contracts";
import { createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";

import { ComputerOverview } from "./screens/computer-overview";
import { SettingsScreen } from "./screens/settings";
import { WindowShell } from "./shell/window-shell";

const rootRoute = createRootRoute({ component: WindowShell });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/computers/$computerId", params: { computerId: ComputerId.parse("cmp_this") } });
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

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsScreen,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, computerRoute, settingsRoute]),
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
