import { AppIcon } from "@mos/ui/components/app-icon";
import { useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";

import { FilesBrowser } from "../files/browser";
import { FilesApp } from "../files/files-app";
import { homePath } from "../files/paths";
import { ComputersApp } from "./computers";
import { NotesApp } from "./notes";
import { claimShelvedNote, shelveNote } from "./notes-store";
import { SettingsApp } from "./settings";
import { TerminalApp } from "../terminal/terminal-app";

export type AppProps = { readonly windowId: string; readonly inPlace?: boolean };

export type MatrixApp = {
  readonly id: string;
  readonly name: string;
  readonly icon: ReactNode;
  readonly component: ComponentType<AppProps>;
  readonly size: { readonly width: number; readonly height: number };
  readonly instances: "single" | "many";
  readonly onOpen?: (windowId: string, siblings: readonly string[]) => void;
  readonly onClose?: (windowId: string) => void;
};

const FilesInPlace = () => {
  const [path, setPath] = useState(homePath);
  return <FilesBrowser path={path} onNavigate={setPath} showPlaces={false} />;
};

const builtIn: readonly MatrixApp[] = [
  {
    id: "computers",
    name: "Computers",
    icon: <AppIcon name="computers" />,
    component: ComputersApp,
    size: { width: 400, height: 440 },
    instances: "single",
  },
  {
    id: "files",
    name: "Files",
    icon: <AppIcon name="files" />,
    component: ({ inPlace }) => (inPlace ? <FilesInPlace /> : <FilesApp />),
    size: { width: 1040, height: 640 },
    instances: "many",
  },
  {
    id: "notes",
    name: "Notes",
    icon: <AppIcon name="notes" />,
    component: NotesApp,
    size: { width: 380, height: 340 },
    instances: "many",
    onOpen: (windowId, siblings) => {
      if (siblings.length === 0) claimShelvedNote(windowId);
    },
    onClose: shelveNote,
  },
  {
    id: "terminal",
    name: "Terminal",
    icon: <AppIcon name="terminal" />,
    component: TerminalApp,
    size: { width: 760, height: 480 },
    instances: "single",
  },
  {
    id: "settings",
    name: "Settings",
    icon: <AppIcon name="settings" />,
    component: SettingsApp,
    size: { width: 640, height: 480 },
    instances: "single",
  },
];

const maxApps = 64;
const listeners = new Set<() => void>();
let apps = builtIn;

export const registerApp = (app: MatrixApp) => {
  if (apps.some((existing) => existing.id === app.id)) throw new Error(`App "${app.id}" is already registered`);
  if (apps.length >= maxApps) throw new Error(`At most ${maxApps} apps can be registered`);
  apps = [...apps, app];
  for (const listener of listeners) listener();
};

export const appById = (id: string) => apps.find((app) => app.id === id);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useApps = () => useSyncExternalStore(subscribe, () => apps);
