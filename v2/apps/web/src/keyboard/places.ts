import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const Place = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("computer"), computerId: ComputerId }),
  z.object({ kind: z.literal("settings") }),
  z.object({ kind: z.literal("project"), projectId: ProjectId }),
  z.object({ kind: z.literal("space"), spaceId: SpaceId }),
  z.object({ kind: z.literal("projects") }),
  z.object({ kind: z.literal("spaces") }),
  z.object({ kind: z.literal("new-project") }),
  z.object({ kind: z.literal("new-space") }),
  z.object({ kind: z.literal("files") }),
]);
export type Place = z.infer<typeof Place>;

const storageKey = "mos.places";
const listeners = new Set<() => void>();

const read = (): readonly Place[] => {
  try {
    const parsed = z
      .array(Place)
      .max(20)
      .safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
};

let places = read();

export const placeKey = (place: Place) => {
  if (place.kind === "computer") return `computer:${place.computerId}`;
  if (place.kind === "project") return `project:${place.projectId}`;
  if (place.kind === "space") return `space:${place.spaceId}`;
  return place.kind;
};

const publish = (next: readonly Place[]) => {
  places = next;
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  for (const listener of listeners) listener();
};

export const openPlace = (place: Place) => {
  if (!places.some((open) => placeKey(open) === placeKey(place))) publish([...places, place].slice(-20));
};

export const closePlace = (key: string) => {
  const index = places.findIndex((place) => placeKey(place) === key);
  if (index === -1) return undefined;
  const next = places.filter((_, position) => position !== index);
  publish(next);
  return next[Math.min(index, next.length - 1)];
};

export const currentPlaces = () => places;

export const hasHistory = () => window.localStorage.getItem(storageKey) !== null;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const usePlaces = () => useSyncExternalStore(subscribe, () => places);
