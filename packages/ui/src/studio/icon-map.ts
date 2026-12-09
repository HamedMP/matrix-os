import {
  Bot, Boxes, Brain, CalendarClock, ChevronDown, Circle, CircleAlert, CircleCheck, CircleDashed, CircleX, Cloud, Ellipsis,
  File, Folder, FolderGit2, Globe, LayoutGrid, Laptop, LoaderCircle, MessageSquare, Monitor, Rabbit, Search, Server, Settings,
  SquareTerminal, Terminal, Users, type LucideIcon,
} from "lucide-react";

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
  studio: SquareTerminal,
  agents: Bot,
  team: Users,
  rabbits: Rabbit,
  brain: Brain,
  schedules: CalendarClock,
  apps: Boxes,
  files: Folder,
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
