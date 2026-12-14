import type { useRouter } from "@tanstack/react-router";

import { closePlace, currentPlaces, placeKey, type Place } from "./places";

type Router = ReturnType<typeof useRouter>;

export const goToPlace = (router: Router, place: Place) =>
  place.kind === "settings"
    ? router.navigate({ to: "/settings" })
    : router.navigate({ to: "/computers/$computerId", params: { computerId: place.computerId } });

export const placeAt = (index: number) => currentPlaces()[index];

export const activePlace = (router: Router): Place | undefined => {
  const match = router.state.matches.at(-1);
  if (match?.routeId === "/settings") return { kind: "settings" };
  const computerId = (match?.params as { computerId?: string } | undefined)?.computerId;
  return currentPlaces().find((place) => place.kind === "computer" && place.computerId === computerId);
};

export const closeActivePlace = (router: Router) => {
  const active = activePlace(router);
  if (!active) return;
  const next = closePlace(placeKey(active));
  if (next) void goToPlace(router, next);
  else void router.navigate({ to: "/" });
};
