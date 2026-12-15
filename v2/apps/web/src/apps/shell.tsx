import { appsOn, type AppRequest } from "@mos/client";
import type { ComputerId } from "@mos/contracts";
import { Link, useMatch, useRouter } from "@tanstack/react-router";
import { createContext, use, type RefObject } from "react";

import { goToPlace } from "../keyboard/navigation";
import { showChat } from "../chat/open";
import { useApps, useWorld } from "../world";
import { AppsSidebar } from "./apps-sidebar";
import { openNewAppChat } from "./open-app-chat";
import type { AppsLocation, AppsPlaceProps } from "./place";

type Router = ReturnType<typeof useRouter>;

export const AppsSearchContext = createContext<RefObject<HTMLInputElement | null> | null>(null);

export const navigateApps = (router: Router, search: AppsLocation, options?: { readonly replace: boolean }) =>
  router.navigate({ to: "/apps", search, replace: options?.replace ?? false });

export const startAppChat = (router: Router, computerId: ComputerId, idea?: string) =>
  openNewAppChat(computerId, (tabId) => showChat(router, tabId), idea);

export const useAppsShell = (location: AppsLocation): AppsPlaceProps => {
  const router = useRouter();
  const apps = useApps();
  const searchRef = use(AppsSearchContext);
  return {
    apps,
    location,
    onNavigate: (search, options) => void navigateApps(router, search, options),
    onOpenApp: (app) => void goToPlace(router, { kind: "installed-app", computerId: app.computerId, appId: app.id }),
    onNewApp: (computerId, idea) => void startAppChat(router, computerId, idea),
    ...(searchRef ? { searchRef } : {}),
  };
};

export const AppsShellSidebar = () => {
  const catalog = useMatch({ from: "/apps", shouldThrow: false });
  const runtime = useMatch({ from: "/app/$computerId/$appId", shouldThrow: false });
  const target: AppRequest | undefined = runtime?.params;
  const world = useWorld();
  const props = useAppsShell(catalog?.search ?? { computerId: target?.computerId });
  const activeApp = appsOn(world.appInstallations, target?.computerId).find((app) => app.id === target?.appId);
  return (
    <AppsSidebar
      {...props}
      {...(activeApp ? { activeApp } : {})}
      renderStoreLink={(search) => <Link to="/apps" search={search} activeOptions={{ exact: true }} />}
    />
  );
};
