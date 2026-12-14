import { useRef, useState } from "react";
import { computerIdFor, ownerSpace, placeKey, workingFolderFor } from "./pageData.js";
import type { LibraryPagesProps, PlaceRow } from "./pageTypes.js";
import { linkProject, linked, type WorkingFolder } from "./spaceModel.js";
import type { StudioSpace } from "@matrix-os/contracts/studio";
import { destinationPath } from "./projectOpen.js";

export interface PlaceAppearance {
  icon?: string;
  color?: string;
  name?: string;
  start?: WorkingFolder;
}
type Entry = { appearance?: PlaceAppearance; projects?: readonly string[] };
type Preferences = Record<string, Entry>;
const MAX_PLACES = 500;
const MAX_LINKS = 100;
const storeKey = (account: string) => "studio.library.pages.v1:" + account;

function folderKey(computerId: string, path: string) {
  return JSON.stringify(["folder", computerId, destinationPath("~", path)]);
}

function folderKeyFor(row: PlaceRow) {
  return row.scope.kind === "project" && row.scope.computerId && row.path ? folderKey(row.scope.computerId, row.path) : undefined;
}

function restore(account: string | null | undefined): Preferences {
  if (!account || typeof window === "undefined") return {};
  try {
    const raw = JSON.parse(window.localStorage.getItem(storeKey(account)) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).slice(-MAX_PLACES).flatMap(([key, value]) => {
      if (!value || typeof value !== "object" || key.length > 500) return [];
      const record = value as Entry;
      const appearance = record.appearance;
      return [[key, {
        appearance: appearance && {
          icon: typeof appearance.icon === "string" ? appearance.icon.slice(0, 40) : undefined,
          color: typeof appearance.color === "string" ? appearance.color.slice(0, 40) : undefined,
          name: typeof appearance.name === "string" ? appearance.name.slice(0, 120) : undefined,
          start: typeof appearance.start?.computerId === "string" && appearance.start.computerId.length <= 256
            ? { computerId: appearance.start.computerId, ...(typeof appearance.start.path === "string"
              && appearance.start.path.length <= 1024 && !/\p{Cc}/u.test(appearance.start.path) ? { path: appearance.start.path } : {}) }
            : undefined,
        },
        projects: Array.isArray(record.projects) ? record.projects.filter((key) => typeof key === "string" && key.length <= 500).slice(-MAX_LINKS) : undefined,
      }]];
    }));
  } catch (error: unknown) {
    console.warn("Could not restore Library place preferences", error instanceof Error ? error.name : "StorageError");
    return {};
  }
}

export function readLibraryStart(account: string | null | undefined, row: PlaceRow, temporary = false) {
  return temporary ? undefined : restore(account)[placeKey(row)]?.appearance?.start;
}

export function usePagePreferences(host: LibraryPagesProps, records: readonly StudioSpace[], temporary: boolean) {
  const account = temporary ? undefined : host.account;
  const [values, setValues] = useState(() => restore(account));

  const latest = useRef(values);
  function save(key: string, value: Entry) {
    const current = account ? restore(account) : latest.current;
    const next = Object.fromEntries([
      ...Object.entries(current).filter(([candidate]) => candidate !== key).slice(1 - MAX_PLACES),
      [key, value],
    ]) as Preferences;
    if (account) window.localStorage.setItem(storeKey(account), JSON.stringify(next));
    latest.current = next;
    setValues(next);
  }
  function appearance(row: PlaceRow) {
    const value = values[placeKey(row)]?.appearance;
    const space = ownerSpace(row, records);
    return space?.color ? { ...value, color: space.color } : value;
  }
  function projectKeys(space: PlaceRow) {
    const saved = values[placeKey(space)]?.projects;
    if (saved) return saved;
    const folder = ownerSpace(space, records)?.linkedProject?.folder;
    const computer = folder && host.spaces && computerIdFor(folder.computer, host.spaces.computers);
    return host.places.Projects.flatMap((row) => row.scope.kind === "project" && row.scope.computerId === computer && row.path && folder
      && destinationPath("~", row.path) === destinationPath("~", folder.path) ? [placeKey(row)] : []);
  }

  return {
    appearance,
    label: (row: PlaceRow) => appearance(row)?.name ?? row.label,
    saveAppearance(row: PlaceRow, appearance: PlaceAppearance, seed?: PlaceRow) {
      const key = placeKey(row);
      save(key, { ...values[key], appearance, ...(seed ? { projects: [placeKey(seed)] } : {}) });
    },
    projectsFor(space: PlaceRow) {
      if (space.scope.kind !== "space") return [];
      const projects = new Set(linked({ projects: projectKeys(space) }));
      return host.places.Projects.filter((row) => projects.has(placeKey(row)) || projects.has(folderKeyFor(row) ?? ""));
    },
    saveProjectSpace(row: PlaceRow, location: { computerId: string; path: string }) {
      const key = placeKey(row);
      save(key, { appearance: { start: location }, projects: [folderKey(location.computerId, location.path)] });
    },
    setProject(space: PlaceRow, project: PlaceRow, present: boolean) {
      const key = placeKey(space);
      const old = values[key];
      const matchingFolder = folderKeyFor(project);
      const oldKeys = projectKeys(space).filter((candidate) => candidate !== matchingFolder);
      const projects = linkProject({ projects: oldKeys }, placeKey(project), present).projects;
      if (projects.length > MAX_LINKS) throw new RangeError("Space project limit");
      const start = old?.appearance?.start ?? workingFolderFor(space, host, ownerSpace(space, records));
      const removedStart = !present && start && project.scope.kind === "project" && start.computerId === project.scope.computerId
        && start.path && project.path && destinationPath("~", start.path) === destinationPath("~", project.path);
      save(key, { ...old, projects, ...(removedStart ? { appearance: { ...old?.appearance, start: { computerId: start.computerId } } } : {}) });
    },
  };
}

export type PagePreferences = ReturnType<typeof usePagePreferences>;
