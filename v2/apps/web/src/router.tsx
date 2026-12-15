import { AppRequest } from "@mos/client";
import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { createHashHistory, createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";

import { InstalledAppPlace } from "./apps/app-place-tab";
import { AppsPlace } from "./apps/apps-place";
import { parseAppsLocation } from "./apps/place";
import { useAppsShell } from "./apps/shell";
import { ChatScreen } from "./chat/chat-screen";
import { DesktopShell } from "./desktop/desktop-shell";
import { FileTab } from "./files/file-tab";
import { FilesPlace } from "./files/files-place";
import { lastFilesPath, parsePath } from "./files/paths";
import { currentPlaces, hasHistory, type Place } from "./keyboard/places";
import { NewProject } from "./library/new-project";
import { NewSpace } from "./library/new-space";
import { viewSearch } from "./library/place-pages";
import { ProjectOverview } from "./library/project-overview";
import { ProjectsDirectory } from "./library/projects-directory";
import { SpacesDirectory } from "./library/spaces-directory";
import { useMode } from "./mode";
import { NothingOpen } from "./screens/nothing-open";
import { SettingsScreen } from "./screens/settings";
import { WindowShell } from "./shell/window-shell";
import { ComputerPlace } from "./terminal/computer-place";
import { AddComputer } from "./computers/add-computer";
import { AllComputersPlace } from "./computers/computer-page";
import { SpaceRoute } from "./computers/space-route";
import { useApps } from "./world";

const Root = () => (useMode() === "desktop" ? <DesktopShell /> : <WindowShell />);

const rootRoute = createRootRoute({ component: Root });

const redirectTo = (place: Place) => {
  switch (place.kind) {
    case "settings":
      return redirect({ to: "/settings" });
    case "projects":
      return redirect({ to: "/projects" });
    case "spaces":
      return redirect({ to: "/spaces" });
    case "new-project":
      return redirect({ to: "/projects/new" });
    case "new-space":
      return redirect({ to: "/spaces/new" });
    case "files":
      return redirect({ to: "/files", search: { path: lastFilesPath() } });
    case "apps":
      return redirect({ to: "/apps", search: place.search });
    case "installed-app":
      return redirect({ to: "/app/$computerId/$appId", params: place });
    case "file":
      return redirect({ to: "/file", search: { path: place.path } });
    case "computer":
      return redirect({ to: "/computers/$computerId", params: { computerId: place.computerId } });
    case "all-computers":
      return redirect({ to: "/computers" });
    case "project":
      return redirect({ to: "/projects/$projectId", params: { projectId: place.projectId } });
    case "space":
      return redirect({ to: "/spaces/$spaceId", params: { spaceId: place.spaceId } });
  }
};

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    const first = currentPlaces()[0];
    if (first) throw redirectTo(first);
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
  validateSearch: viewSearch,
  component: ComputerPlace,
});

const allComputersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/computers",
  validateSearch: viewSearch,
  component: AllComputersPlace,
});

const addComputerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/computers/add",
  component: AddComputer,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsScreen,
});

const projectsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/projects", component: ProjectsDirectory });

const newProjectRoute = createRoute({ getParentRoute: () => rootRoute, path: "/projects/new", component: NewProject });

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId",
  params: {
    parse: ({ projectId }) => ({ projectId: ProjectId.parse(projectId) }),
    stringify: ({ projectId }) => ({ projectId }),
  },
  validateSearch: viewSearch,
  component: ProjectOverview,
});

const filesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/files",
  validateSearch: (search: Record<string, unknown>): { path?: string | undefined } => ({
    path: parsePath(search["path"]),
  }),
  component: FilesPlace,
});

const fileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/file",
  validateSearch: (search: Record<string, unknown>): { path?: string | undefined } => ({
    path: parsePath(search["path"]),
  }),
  component: FileTab,
});

const appsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/apps",
  validateSearch: parseAppsLocation,
  component: function AppsRoute() {
    const props = useAppsShell(appsRoute.useSearch());
    return <AppsPlace {...props} />;
  },
});

const installedAppRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app/$computerId/$appId",
  params: {
    parse: (params) => AppRequest.parse(params),
    stringify: ({ computerId, appId }) => ({ computerId, appId }),
  },
  component: function InstalledAppRoute() {
    return <InstalledAppPlace {...installedAppRoute.useParams()} apps={useApps()} />;
  },
});

const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chats/$tabId",
  params: {
    parse: ({ tabId }) => ({ tabId: /^[a-z0-9-]{8,64}$/.test(tabId) ? tabId : "missing" }),
    stringify: ({ tabId }) => ({ tabId }),
  },
  component: ChatScreen,
});

const spacesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/spaces", component: SpacesDirectory });

const newSpaceRoute = createRoute({ getParentRoute: () => rootRoute, path: "/spaces/new", component: NewSpace });

const spaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/spaces/$spaceId",
  params: {
    parse: ({ spaceId }) => ({ spaceId: SpaceId.parse(spaceId) }),
    stringify: ({ spaceId }) => ({ spaceId }),
  },
  validateSearch: viewSearch,
  component: SpaceRoute,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    computerRoute,
    allComputersRoute,
    addComputerRoute,
    settingsRoute,
    projectsRoute,
    newProjectRoute,
    projectRoute,
    spacesRoute,
    newSpaceRoute,
    spaceRoute,
    filesRoute,
    fileRoute,
    appsRoute,
    installedAppRoute,
    chatRoute,
  ]),
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
