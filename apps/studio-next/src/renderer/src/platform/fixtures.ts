import type { StudioComputer } from "./computers";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the five computers drawn in
 * Figma 3b.13 / 3b.1 / 4.1. Never shown with live data. Used for pixel comparison.
 */
export const FIGMA_COMPUTERS: StudioComputer[] = [
  { slot: "primary", label: "Main computer", kind: "cloud", health: "online", meta: "7 running", identity: { emoji: "🐇", color: "violet" } },
  { slot: "this-mac", label: "This Mac", kind: "this-mac", health: "online", meta: "local", identity: { emoji: "🦊", color: "yellow" } },
  { slot: "build-server", label: "build-server", kind: "ssh", health: "online", meta: "ssh", identity: { emoji: "🐙", color: "brown" } },
  { slot: "kiki-staging", label: "kiki-staging", kind: "ssh", health: "reconnecting", meta: "retry 3", identity: { emoji: "🐳", color: "cyan" } },
  { slot: "old-laptop", label: "old-laptop", kind: "offline-laptop", health: "offline", meta: "3d ago", identity: { emoji: "🦉", color: "slate" } },
];
