import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";

import { lastFilesPath } from "../files/paths";
import { closePlace, currentPlaces, placeKey, type Place } from "./places";

type Router = ReturnType<typeof useRouter>;
type Match = { readonly routeId: string; readonly params: unknown };

const param = (params: unknown, key: string): unknown =>
  typeof params === "object" && params !== null && key in params ? Reflect.get(params, key) : undefined;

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
    case "/computers/$computerId": {
      const computerId = ComputerId.safeParse(param(match.params, "computerId"));
      return computerId.success ? { kind: "computer", computerId: computerId.data } : undefined;
    }
    case "/projects/$projectId": {
      const projectId = ProjectId.safeParse(param(match.params, "projectId"));
      return projectId.success ? { kind: "project", projectId: projectId.data } : undefined;
    }
    case "/spaces/$spaceId": {
      const spaceId = SpaceId.safeParse(param(match.params, "spaceId"));
      return spaceId.success ? { kind: "space", spaceId: spaceId.data } : undefined;
    }
    default:
      return undefined;
  }
};

export const useCurrentPlace = () => {
  const router = useRouter();
  const key = useRouterState({
    select: (state) => {
      const place = placeOfMatch(state.matches.at(-1));
      return place ? placeKey(place) : undefined;
    },
  });
  return useMemo(() => (key ? placeOfMatch(router.state.matches.at(-1)) : undefined), [key, router]);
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
    case "computer":
      return router.navigate({ to: "/computers/$computerId", params: { computerId: place.computerId } });
    case "project":
      return router.navigate({ to: "/projects/$projectId", params: { projectId: place.projectId } });
    case "space":
      return router.navigate({ to: "/spaces/$spaceId", params: { spaceId: place.spaceId } });
  }
};

export const placeAt = (index: number) => currentPlaces()[index];

export const activePlace = (router: Router): Place | undefined => {
  const place = placeOfMatch(router.state.matches.at(-1));
  if (!place) return undefined;
  const key = placeKey(place);
  return currentPlaces().find((open) => placeKey(open) === key);
};

export const closeActivePlace = (router: Router) => {
  const active = activePlace(router);
  if (!active) return;
  const next = closePlace(placeKey(active));
  if (next) void goToPlace(router, next);
  else void router.navigate({ to: "/" });
};

export const leavePlace = (router: Router, place: Place, fallback: Place) => {
  const next = closePlace(placeKey(place));
  void goToPlace(router, next ?? fallback);
};
