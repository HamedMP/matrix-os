import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { createContext, useContext, type ReactNode } from "react";
import type { StudioSidebarV1Model, StudioSidebarV1Scope, StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";
import type { MenuSection } from "./Menu.js";
import type { TabView } from "./TabBar.js";
import type { Bindings, Row } from "./library-navigation.js";

import type { StudioFolderBrowserController, StudioFolderBrowserHost } from "../folder-browser/folder-browser-host.js";
import type { StudioSpacesSnapshot } from "./studio-spaces.js";

export const directories = ["Computers", "Projects", "Spaces"] as const;
export const views = ["All sessions", "Agents", "Terminals", "Chats"] as const;
export type LibraryPage = (typeof directories)[number] | (typeof views)[number];
export interface LibraryProps {
  children: ReactNode;
  onSearchStudio?(): void;
  account?: string | null;
  projectRename?(row: StudioSidebarV1ScopeRow): import("./PlaceTitle.js").RenamePlace | undefined;
  folder?: { controller: StudioFolderBrowserController; host: StudioFolderBrowserHost };
  spacesController?: import("./studio-spaces.js").StudioSpacesController;
  spacesState?: StudioSpacesSnapshot["status"];
  retrySpaces?: () => void;
  temporarySpaces?: boolean;
  startTemporarySpaces?: () => void;
  model: StudioSidebarV1Model;
  selection: StudioSidebarV1Scope;
  onSelect(scope: StudioSidebarV1Scope): void;
  openScope(scope: SidebarScope): void;
  canOpen(scope: SidebarScope): boolean;
  onOpen(row: SidebarRow): void;
  tabs: readonly TabView[];
  activeId: string | null;
  isAppsTab?(id: string): boolean;
  onActivate(id: string): void;
  onClose(id: string): void;
  reorder?(ids: string[]): void;
  onNew(): void;
  onNewChat(): void;
  newMenu?: readonly MenuSection[];
  create?: Partial<Record<(typeof directories)[number], () => void>>;
  rowMenu?: (row: SidebarRow) => readonly MenuSection[];
  scopeMenu?: (scope: StudioSidebarV1ScopeRow) => readonly MenuSection[] | null;
  disabled?: boolean;
  collapsed?: boolean;
  browser?: boolean;
  inventory?: () => SidebarRow[];
  tabRef?: (id: string) => StudioTabRef | null | undefined;
  sessionKey?: (id: string) => string | undefined;
}
export interface LibraryState extends LibraryProps {
  appearance(row: StudioSidebarV1ScopeRow): import("./LibraryAppearance.js").Appearance | undefined;
  editPlace(row: StudioSidebarV1ScopeRow, element?: HTMLElement): void;
  project?: StudioSidebarV1ScopeRow;
  top: TabView[];
  left: TabView[];
  activeTop: string | null;
  activeLeft: string | null;
  preview: string | null;
  pinned: string[];
  hint?: Row;
  keys: Bindings;
  page: LibraryPage | null;
  quick: boolean;
  jump: { current: Array<() => void> };
  show(page: LibraryPage | null, quick?: boolean): void;
  choose(row: StudioSidebarV1ScopeRow): void;
  move(id: string, to: number): void;
  pin(id: string): void;
  keep(): void;
  history(delta: number): void;
  appsVisible: boolean;
  returnFromApps(): void;
  backward: boolean;
  forward: boolean;
  scopes: Record<(typeof directories)[number], StudioSidebarV1ScopeRow[]>;
  owner(id: string): StudioSidebarV1ScopeRow | undefined;
}
export const LibraryContext = createContext<LibraryState | null>(null);
export const useLibrary = () => useContext(LibraryContext);
export const sessionTab = (tab: TabView) => tab.kind === "chat" || tab.kind === "terminal";
export const libraryCommand = "studio-library-command";
export function dispatchLibraryCommand(id: string, activeId?: string | null) {
  return !window.dispatchEvent(new CustomEvent(libraryCommand, { detail: { id, activeId }, cancelable: true }));
}
