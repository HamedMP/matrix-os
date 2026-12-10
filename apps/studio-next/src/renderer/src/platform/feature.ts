import type { MatrixClient } from "@matrix-os/client";
import type { ComponentType, ReactNode } from "react";
import type { AgentStatus, Glyph } from "@matrix-os/studio-ui";
import type { StudioComputer } from "./computers";
import type { Notify } from "./notifications";

/**
 * The plug-in contract. Every feature lives in `src/features/<id>/` and default-exports
 * `defineFeature({...})` from `src/features/<id>/index.ts`. The shell discovers features
 * with import.meta.glob, so adding a feature never touches shared files.
 */

/** A glyph: a lucide icon or a custom component that draws at `size` in currentColor (from the design system). */
export type { Glyph, GlyphProps } from "@matrix-os/studio-ui";

/** An open tab. `kind` names a surface some feature registered. */
export interface Tab {
  id: string;
  kind: string;
  title: string;
  /** Runtime slot of the computer this tab runs on; null for computer-less tabs (a plain chat). */
  computer: string | null;
  status?: AgentStatus;
  /** Feature-owned, serializable parameters (session id, path, ...). */
  params: Record<string, string | number | boolean | null>;
}

export interface SurfaceProps { tab: Tab; active: boolean }

export interface SurfaceDefinition {
  /** Tab glyph (14px). */
  icon: Glyph;
  component: ComponentType<SurfaceProps>;
  /** Return a question to confirm before the tab closes (⌘W), or null to close at once. */
  confirmClose?(tab: Tab): { title: string; body?: string; confirm: string } | null;
  /** ⌘⇧T and session restore: false when the tab's session is gone (an ended terminal, a deleted chat). Default true. */
  canReopen?(tab: Tab): boolean;
  /** A tab-specific lead in place of `icon` (a space's colour square, a project's letter tile; Figma 95.12). */
  tabLead?: ComponentType<{ tab: Tab }>;
}

/** What commands, new-tab actions and status items can do. */
export interface ShellContext {
  client: MatrixClient;
  computers: readonly StudioComputer[];
  activeTab: Tab | null;
  openTab(tab: Omit<Tab, "id"> & { id?: string }): string;
  closeTab(id: string): void;
  setRail(featureId: string): void;
  toggleRightPanel(panelId?: string): void;
  openPalette(): void;
  notify: Notify;
}

export interface CommandDefinition {
  /** Unique, namespaced: "terminal.new", "chat.new". */
  id: string;
  title: string;
  /** "mod+t", "mod+shift+d", "ctrl+tab". mod = ⌘ on macOS, Ctrl elsewhere. */
  keys?: string;
  group?: string;
  /** Hidden from the palette (still runs from keys and code). */
  hidden?: boolean;
  /** Palette row icon (16px, Figma 3b.9). Well-known ids get a default. */
  icon?: Glyph;
  /** Muted context after the title in the palette, e.g. "in matrix-os", "current tab". */
  context?(ctx: ShellContext): string | null;
  /** Offered in the palette's no-results state (3b.11) with what was typed, e.g. `Run "kubectl" in a new terminal`. `run` then gets `{ query }`. */
  queryLabel?(query: string): string;
  /** Column group in the shortcut sheet (3b.12): General, Tabs, Terminal panes, Attention, Chat, Computers. Defaults to `group`. */
  sheetGroup?: string;
  /** How the sheet shows a family of keys, e.g. "mod+1…9" for "Go to tab 1–9". */
  sheetKeys?: string;
  /** Title in the shortcut sheet when it differs from the palette title. */
  sheetTitle?: string;
  enabled?(ctx: ShellContext): boolean;
  run(ctx: ShellContext, input?: { query: string }): void | Promise<void>;
}

export interface RailEntry {
  label: string;
  icon: Glyph;
  /** Sort key. Figma order: Studio 10, Agents 20, Team 30, Rabbits 40, Brain 50, Schedules 60, Apps 70, More 80; Settings is bottom. */
  order: number;
  position?: "top" | "bottom";
  /** false: listed under "Not pinned" in Customize the rail (Figma 91: Tasks, Files, Browser, Mail) until the user pins it. */
  pinnedByDefault?: boolean;
  /** A small dot on the rail item (needs-you). */
  useBadge?(): boolean;
}

/** One row a feature contributes to the Studio sidebar tree (computer -> project -> session). */
export interface SessionRow {
  id: string;
  /** Runtime slot, or null for the computer-less "Chats" group. */
  computer: string | null;
  project?: { id: string; name: string; letter?: string; meta?: string };
  icon: Glyph;
  title: string;
  status: AgentStatus;
  meta?: string;
  metaTone?: "faint" | "needs-you" | "failed" | "working";
  selected?: boolean;
  open(ctx: ShellContext): void;
}

export interface SessionSource { id: string; useRows(): readonly SessionRow[] }

/** A popover a status item opens above itself (17.3 Ports, 11.2 usage); the shell owns open/close. */
export type StatusPopover = ComponentType<{ anchor: { readonly current: HTMLElement | null }; open: boolean; onClose(): void }>;
export interface StatusItem { icon?: ReactNode; label: string; title?: string; onClick?(ctx: ShellContext): void; popover?: StatusPopover }
export interface StatusItemDefinition { id: string; side: "left" | "right"; order: number; useItem(): StatusItem | null }

/**
 * A right-panel tab. Panels with an `order` sit in the icon strip (Figma 3b.14: Files 10, Changes 20,
 * Search 30, Preview 40, Agent browser 45, Tests & CI 300), the title as tooltip; well-known ids get
 * their Figma icon and order from the shell. `strip: false` panels (Chat history) open on their own
 * with a title header instead.
 */
export interface RightPanelDefinition {
  id: string;
  title: string;
  component: ComponentType;
  icon?: Glyph;
  order?: number;
  strip?: boolean;
  /** Panel width in px while this tab shows (Figma: 340 default, Tests & CI 400, Preview 480). */
  width?: number;
  /** A count on the strip icon (Changes: files changed). Null or 0 hides it. */
  useCount?(): number | null;
}

/** An entry in the "+" picker: what a new tab on a computer can be. */
export interface NewTabAction {
  id: string;
  label: string;
  icon: Glyph;
  order: number;
  /** Keyboard hint shown in the picker, e.g. "⌘T". */
  hint?: string;
  run(ctx: ShellContext, computer: string): void;
}

export interface FeatureRegistration {
  /** Must equal the folder name. */
  id: string;
  rail?: RailEntry;
  /** Sidebar body while this feature's rail item is active. */
  sidebar?: ComponentType;
  /** Main area while this feature's rail item is active and no tab is open. */
  home?: ComponentType;
  /**
   * The home takes over the main card while this rail item is active: no tab bar or right panel,
   * open tabs stay mounted but hidden (Settings, Figma 3g.1 `3048:9886`).
   */
  takeover?: boolean;
  surfaces?: Record<string, SurfaceDefinition>;
  commands?: readonly CommandDefinition[];
  sessions?: SessionSource;
  statusItems?: readonly StatusItemDefinition[];
  rightPanels?: readonly RightPanelDefinition[];
  newTab?: readonly NewTabAction[];
  /** App-wide overlays this feature owns (e.g. a picker that opens from a key anywhere). Mounted once, always; render null when closed. */
  overlays?: readonly ComponentType[];
}

export function defineFeature(feature: FeatureRegistration): FeatureRegistration {
  return feature;
}
