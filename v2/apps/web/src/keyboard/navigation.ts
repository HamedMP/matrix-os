import { AppRequest } from "@mos/client";
import { ComputerId, FilePath, ProjectId, SpaceId } from "@mos/contracts";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";

import { SavedAppsLocation } from "../apps/place";
import { lastFilesPath } from "../files/paths";
import { closePlace, currentPlaces, isPlaceOpen, onCloseBlocked, placeKey, type Place } from "./places";

type Router = ReturnType<typeof useRouter>;
type Match = { readonly routeId: string; readonly params: unknown; readonly search?: unknown };

const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null && key in record ? Reflect.get(record, key) : undefined;

export const placeOfMatch = (match: Match | undefined): Place | undefined => {
  switch (match?.routeId) {
    case "/settings":
      return { kind: "settings" };
    case "/projects":
      return { kind: "projects" };
    case "/spaces":
      return { kind: "spaces" };
    case "/projects/new":
      return { kind: "new-project" };
    case "/spaces/new":
      return { kind: "new-space" };
    case "/files":
      return { kind: "files" };
    case "/apps": {
      const search = SavedAppsLocation.safeParse(match.search);
      return { kind: "apps", search: search.success ? search.data : {} };
    }
    case "/app/$computerId/$appId": {
      const app = AppRequest.safeParse(match.params);
      return app.success ? { kind: "installed-app", ...app.data } : undefined;
    }
    case "/file": {
      const path = FilePath.safeParse(field(match.search, "path"));
      return path.success ? { kind: "file", path: path.data } : undefined;
    }
    case "/computers":
      return { kind: "all-computers" };
    case "/computers/$computerId": {
      const computerId = ComputerId.safeParse(field(match.params, "computerId"));
      return computerId.success ? { kind: "computer", computerId: computerId.data } : undefined;
    }
    case "/projects/$projectId": {
      const projectId = ProjectId.safeParse(field(match.params, "projectId"));
      return projectId.success ? { kind: "project", projectId: projectId.data } : undefined;
    }
    case "/spaces/$spaceId": {
      const spaceId = SpaceId.safeParse(field(match.params, "spaceId"));
      return spaceId.success ? { kind: "space", spaceId: spaceId.data } : undefined;
    }
    default:
      return undefined;
  }
};

export const useCurrentPlace = () => {
  const router = useRouter();
  const identity = useRouterState({
    select: (state) => {
      const place = placeOfMatch(state.matches.at(-1));
      if (place?.kind === "apps") return JSON.stringify(place);
      return place ? placeKey(place) : undefined;
    },
  });
  useEffect(() => onCloseBlocked((place) => void goToPlace(router, place)), [router]);
  return useMemo(() => (identity ? placeOfMatch(router.state.matches.at(-1)) : undefined), [identity, router]);
};

export const goToPlace = (router: Router, place: Place) => {
  switch (place.kind) {
    case "settings":
      return router.navigate({ to: "/settings" });
    case "projects":
      return router.navigate({ to: "/projects" });
    case "spaces":
      return router.navigate({ to: "/spaces" });
    case "new-project":
      return router.navigate({ to: "/projects/new" });
    case "new-space":
      return router.navigate({ to: "/spaces/new" });
    case "files":
      return router.navigate({ to: "/files", search: { path: lastFilesPath() } });
    case "apps":
      return router.navigate({ to: "/apps", search: place.search });
    case "installed-app":
      return router.navigate({ to: "/app/$computerId/$appId", params: place });
    case "file":
      return router.navigate({ to: "/file", search: { path: place.path } });
    case "computer":
      return router.navigate({ to: "/computers/$computerId", params: { computerId: place.computerId } });
    case "all-computers":
      return router.navigate({ to: "/computers" });
    case "project":
      return router.navigate({ to: "/projects/$projectId", params: { projectId: place.projectId } });
    case "space":
      return router.navigate({ to: "/spaces/$spaceId", params: { spaceId: place.spaceId } });
  }
};

export const placeAt = (index: number) => currentPlaces()[index];

export const cyclePlace = (router: Router, step: 1 | -1) => {
  const open = currentPlaces();
  if (open.length === 0) return;
  const active = activePlace(router);
  const index = active ? open.findIndex((place) => placeKey(place) === placeKey(active)) : -1;
  const next = index < 0 ? open.at(step === 1 ? 0 : -1) : open.at((index + step + open.length) % open.length);
  if (next) void goToPlace(router, next);
};

export const activePlace = (router: Router): Place | undefined => {
  const place = placeOfMatch(router.state.matches.at(-1));
  if (!place) return undefined;
  const key = placeKey(place);
  return currentPlaces().find((open) => placeKey(open) === key);
};

const closeAndGo = (router: Router, key: string, force: boolean) => {
  const next = closePlace(key, force);
  if (next) void goToPlace(router, next);
  else if (!isPlaceOpen(key)) void router.navigate({ to: "/" });
};

export const closeActivePlace = (router: Router) => {
  const active = activePlace(router);
  if (active) closeAndGo(router, placeKey(active), false);
};

export const forceClosePlace = (router: Router, place: Place) => closeAndGo(router, placeKey(place), true);

export const leavePlace = (router: Router, place: Place, fallback: Place) => {
  const next = closePlace(placeKey(place));
  void goToPlace(router, next ?? fallback);
};
