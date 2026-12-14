import type { WorldSnapshot } from "@mos/client";
import type { useRouter } from "@tanstack/react-router";

import { goToPlace, leavePlace } from "../keyboard/navigation";
import { currentPlaces, type Place } from "../keyboard/places";

type Router = ReturnType<typeof useRouter>;

const homePlace = (world: WorldSnapshot): Place | undefined => {
  const home = world.computers.find((computer) => computer.isThisComputer) ?? world.computers[0];
  return home ? { kind: "computer", computerId: home.id } : undefined;
};

export const backToApp = (router: Router, world: WorldSnapshot) => {
  const places = currentPlaces();
  const index = places.findIndex((place) => place.kind === "settings");
  const before = index > 0 ? places[index - 1] : undefined;
  const target = before ?? places.find((place) => place.kind !== "settings") ?? homePlace(world);
  if (target) void goToPlace(router, target);
};

export const closeSettings = (router: Router, world: WorldSnapshot) => {
  const fallback = homePlace(world);
  if (fallback) leavePlace(router, { kind: "settings" }, fallback);
};
