import type { StudioCheckout, StudioProjectId, StudioSpace, StudioSpaceComputer } from "@matrix-os/contracts/studio";
import type { MutableRefObject } from "react";
import type { StudioFolderBrowserHost } from "../../folder-browser/folder-browser-host.js";
import type { SidebarSpaceItemFact } from "../../model/sidebar-owner-spaces.js";
import type { SidebarRow } from "../../model/session-tree.js";
import type { StudioSidebarV1Model, StudioSidebarV1ScopeRow } from "../../model/sidebar-v1.js";
import type { StudioProjectPageHost } from "../../project-page/project-page-host.js";
import type { StudioSpacesController } from "../../shell/studio-spaces.js";
import type { CheckoutLocation } from "./checkouts.js";

export type PlaceRow = StudioSidebarV1ScopeRow;
export type SessionRow = Extract<SidebarRow, { type: "session" | "chat" }>;
export type DirectoryKind = "Computers" | "Projects" | "Spaces";
export type LaunchKind = "agent" | "terminal" | "chat";
export type PageRoute = { kind: "overview"; row: PlaceRow; section?: string }
  | { kind: "directory"; directory: DirectoryKind }
  | { kind: "new-project" };
export type PageDialog = ({ kind: "edit"; row?: PlaceRow; seed?: { project?: PlaceRow; tab?: SessionRow } }
  | { kind: "membership"; resource: "tab" | "project" | "tabs" | "projects"; place?: PlaceRow; tab?: SessionRow }) & { anchor: HTMLElement };

export interface ProjectBinding {
  id: StudioProjectId;
  host: StudioProjectPageHost;
}

export interface PageSpaces {
  controller: StudioSpacesController;
  computers: Readonly<Record<string, StudioSpaceComputer>>;
  facts: readonly SidebarSpaceItemFact[];
  onCreated?(space: StudioSpace): void;
  onMembershipChanged?(): void;
}

export interface PageLaunchTarget {
  row: PlaceRow;
  computerId?: string;
  path?: string;
  checkout?: StudioCheckout;
  newWorktree?: boolean;
}

export interface LibraryPagesProps {
  account?: string | null;
  model: StudioSidebarV1Model;
  places: Readonly<Record<DirectoryKind, readonly PlaceRow[]>>;
  route: PageRoute | null;
  onRoute(route: PageRoute): void;
  onBack(): void;
  onOpenSession(row: SessionRow): void;
  onLaunch?(kind: LaunchKind, target: PageLaunchTarget): void;
  onDetach?(row: PlaceRow): void;
  onAddComputer?(): void;
  onProjectComplete?(): void;
  onProjectSpaceCreated?(space: StudioSpace, location: { computerId: string; path: string }): void;
  dialog?: PageDialog | null;
  onDialog?(dialog: PageDialog | null): void;
  quick?: boolean;
  jump?: MutableRefObject<Array<() => void>>;
  openSessionKeys?: readonly string[];
  activeSessionKey?: string;
  lastComputerId?: string;
  folder?: StudioFolderBrowserHost;
  spaces?: PageSpaces;
  projectFor?(row: PlaceRow): ProjectBinding | null;
  renameProject?(row: PlaceRow): ((name: string) => Promise<unknown>) | undefined;
  updateComputer?(row: PlaceRow, name: string): Promise<unknown>;
  classifyCheckout?(checkout: StudioCheckout): CheckoutLocation["kind"] | undefined;
}
