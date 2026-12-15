import { AppRequest } from "@mos/client";
import { ComputerId, FilePath, ProjectId, SpaceId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

import { SavedAppsLocation } from "../apps/place";

const Place = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("computer"), computerId: ComputerId }),
  z.object({ kind: z.literal("all-computers") }),
  z.object({ kind: z.literal("settings") }),
  z.object({ kind: z.literal("project"), projectId: ProjectId }),
  z.object({ kind: z.literal("space"), spaceId: SpaceId }),
  z.object({ kind: z.literal("projects") }),
  z.object({ kind: z.literal("spaces") }),
  z.object({ kind: z.literal("new-project") }),
  z.object({ kind: z.literal("new-space") }),
  z.object({ kind: z.literal("files") }),
  z.object({ kind: z.literal("file"), path: FilePath }),
  z.object({ kind: z.literal("apps"), search: SavedAppsLocation }),
  AppRequest.extend({ kind: z.literal("installed-app") }),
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
  if (place.kind === "file") return `file:${place.path}`;
  if (place.kind === "installed-app") return `installed-app:${place.computerId}:${place.appId}`;
  return place.kind;
};

const publish = (next: readonly Place[]) => {
  places = next;
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  for (const listener of listeners) listener();
};

type CloseGuard = (place: Place, ask: boolean) => boolean;
const guards = new Map<Place["kind"], CloseGuard>();
const placeLimit = 20;

export const openPlace = (place: Place) => {
  const key = placeKey(place);
  const existing = places.find((open) => placeKey(open) === key);
  if (existing) {
    if (
      place.kind === "apps" &&
      existing.kind === "apps" &&
      JSON.stringify(existing.search) !== JSON.stringify(place.search)
    ) {
      publish(places.map((open) => (open === existing ? place : open)));
    }
    return;
  }
  const next = [...places, place];
  while (next.length > placeLimit) {
    const index = next.slice(0, -1).findIndex((open) => guards.get(open.kind)?.(open, false) !== false);
    next.splice(index === -1 ? 0 : index, 1);
  }
  publish(next);
};

const blockedListeners = new Set<(place: Place) => void>();

export const guardClose = (kind: Place["kind"], guard: CloseGuard) => {
  guards.set(kind, guard);
};

export const onCloseBlocked = (listener: (place: Place) => void) => {
  blockedListeners.add(listener);
  return () => {
    blockedListeners.delete(listener);
  };
};

export const isPlaceOpen = (key: string) => places.some((place) => placeKey(place) === key);

export const closePlace = (key: string, force = false) => {
  const index = places.findIndex((place) => placeKey(place) === key);
  const closing = places[index];
  if (closing === undefined) return undefined;
  if (!force && guards.get(closing.kind)?.(closing, true) === false) {
    for (const listener of blockedListeners) listener(closing);
    return undefined;
  }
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
