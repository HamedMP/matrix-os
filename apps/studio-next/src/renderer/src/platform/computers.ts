/**
 * Computers as the shell sees them: the platform inventory (`client.computers.list`)
 * plus identity (emoji + color, section 89) and a coarse kind for the row glyph.
 */
export const COMPUTER_COLORS = ["violet", "brown", "pink", "yellow", "cyan", "lime", "fuchsia", "slate"] as const;
export type ComputerColor = (typeof COMPUTER_COLORS)[number];
export const COMPUTER_EMOJI = ["🐇", "🐙", "🦊", "🦉", "🐝", "🐢", "🦋", "🐳"] as const;

export interface ComputerIdentity { emoji: string; color: ComputerColor }

export type ComputerKind = "cloud" | "this-mac" | "ssh" | "offline-laptop";
export type ComputerHealth = "online" | "reconnecting" | "offline";

export interface StudioComputer {
  /** Runtime slot: the stable id used by `client.computer(slot)`. */
  slot: string;
  label: string;
  kind: ComputerKind;
  health: ComputerHealth;
  /** Short right-hand meta in rows: "7 running", "local", "ssh", "retry 3", "3d ago". */
  meta: string;
  identity: ComputerIdentity;
}

/** Stable identity for a computer that has none saved yet: the primary is the violet rabbit. */
export function defaultIdentity(slot: string, index: number): ComputerIdentity {
  if (slot === "primary") return { emoji: "🐇", color: "violet" };
  let hash = 0;
  for (const char of slot) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const pick = (hash + index) % COMPUTER_COLORS.length;
  return { emoji: COMPUTER_EMOJI[(pick + 1) % COMPUTER_EMOJI.length]!, color: COMPUTER_COLORS[(pick + 1) % COMPUTER_COLORS.length]! };
}

interface InventoryItem { runtimeSlot: string; label?: string | null; availability?: string | null; kind?: string | null }

/** Maps platform inventory rows to shell computers. Unknown availability reads as reconnecting, not online. */
export function toStudioComputers(items: readonly InventoryItem[]): StudioComputer[] {
  return items.map((item, index) => {
    const health: ComputerHealth = item.availability === "available" ? "online" : item.availability === "offline" ? "offline" : "reconnecting";
    return {
      slot: item.runtimeSlot,
      label: item.label?.trim() || item.runtimeSlot,
      kind: item.kind === "local" ? "this-mac" : item.kind === "ssh" ? "ssh" : "cloud",
      health,
      meta: health === "online" ? "" : health === "offline" ? "offline" : "reconnecting",
      identity: defaultIdentity(item.runtimeSlot, index),
    };
  });
}
