import {
  Bot, Brain, CalendarClock, ChevronDown, Circle, CircleAlert, CircleCheck, CircleDashed, CircleX, Cloud, Ellipsis,
  File, Folder, FolderGit2, Globe, Inbox, Layers, LayoutGrid, Laptop, LoaderCircle, MessageSquare, Monitor, Rabbit, Search, Server, Settings,
  Terminal, Users, createLucideIcon, type LucideIcon,
} from "lucide-react";

/** Figma icon/swarm `3179:175807`: three filled nodes joined by links (Agents rail item), on lucide's 24 grid. */
export const AgentsSwarm: LucideIcon = createLucideIcon("agents-swarm", [
  ["path", { d: "M10.17 8.7 7.08 14.55", key: "l1" }],
  ["path", { d: "M13.83 8.7 16.92 14.55", key: "l2" }],
  ["path", { d: "M9.15 18h5.7", key: "l3" }],
  ["circle", { cx: "12", cy: "5.25", r: "2.625", fill: "currentColor", stroke: "none", key: "n1" }],
  ["circle", { cx: "5.25", cy: "18", r: "2.625", fill: "currentColor", stroke: "none", key: "n2" }],
  ["circle", { cx: "18.75", cy: "18", r: "2.625", fill: "currentColor", stroke: "none", key: "n3" }],
]);

/**
 * One icon per action kind (Figma 02 Iconography `3055:17479`, fixes P4). Every Studio surface reads
 * icons from here; nothing picks its own icon for the same kind.
 */
export const STUDIO_KIND_ICONS = {
  terminal: Terminal,
  chat: MessageSquare,
  file: File,
  bot: Bot,
  project: FolderGit2,
  app: LayoutGrid,
  browser: Globe,
  search: Search,
  more: Ellipsis,
  chevron: ChevronDown,
} as const satisfies Record<string, LucideIcon>;

export type StudioKindIcon = keyof typeof STUDIO_KIND_ICONS;

/** computer = monitor / laptop / server (`3055:17479`). */
export const STUDIO_COMPUTER_ICONS = {
  local: Laptop,
  ssh: Server,
  matrix: Cloud,
  owned: Monitor,
} as const satisfies Record<string, LucideIcon>;

export type StudioComputerIconKind = keyof typeof STUDIO_COMPUTER_ICONS;

export const STUDIO_RAIL_ICONS = {
  studio: Layers,
  agents: AgentsSwarm,
  team: Users,
  rabbits: Rabbit,
  brain: Brain,
  schedules: CalendarClock,
  apps: LayoutGrid,
  files: Folder,
  inbox: Inbox,
  more: Ellipsis,
  settings: Settings,
} as const satisfies Record<string, LucideIcon>;

export const STUDIO_STATUS_ICONS = {
  working: LoaderCircle,
  "needs-you": CircleAlert,
  done: CircleCheck,
  failed: CircleX,
  idle: Circle,
  offline: CircleDashed,
  none: Circle,
} as const satisfies Record<string, LucideIcon>;

export type StudioStatusKind = keyof typeof STUDIO_STATUS_ICONS;
