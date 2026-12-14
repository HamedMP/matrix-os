import { ComputerId } from "@mos/contracts";
import { createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";

import { DesktopShell } from "./desktop/desktop-shell";
import { currentPlaces, hasHistory } from "./keyboard/places";
import { useMode } from "./mode";
import { ComputerOverview } from "./screens/computer-overview";
import { NothingOpen } from "./screens/nothing-open";
import { SettingsScreen } from "./screens/settings";
import { WindowShell } from "./shell/window-shell";

const Root = () => (useMode() === "desktop" ? <DesktopShell /> : <WindowShell />);

const rootRoute = createRootRoute({ component: Root });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    const first = currentPlaces()[0];
    if (first?.kind === "settings") throw redirect({ to: "/settings" });
    if (first) throw redirect({ to: "/computers/$computerId", params: { computerId: first.computerId } });
    if (!hasHistory()) {
      throw redirect({ to: "/computers/$computerId", params: { computerId: ComputerId.parse("cmp_this") } });
    }
  },
  component: NothingOpen,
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
