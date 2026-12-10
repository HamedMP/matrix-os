import { COMPUTER_IDENTITY_COLORS, COMPUTER_IDENTITY_EMOJI, COMPUTER_IDENTITY_ICONS } from "@matrix-os/contracts/studio";

/** Figma section 89 `3431:237035`: the identity accents, in assignment order (the platform store's own list). */
export const COMPUTER_COLORS = COMPUTER_IDENTITY_COLORS;
export type ComputerColor = (typeof COMPUTER_COLORS)[number];

/** The picker's 24 emoji (Figma Icon and color picker `3433:237374`), in assignment order. */
export const COMPUTER_EMOJI = COMPUTER_IDENTITY_EMOJI;

/** The picker's 16 icons (Lucide), in Figma's order. */
export const COMPUTER_ICONS = COMPUTER_IDENTITY_ICONS;
export type ComputerIcon = (typeof COMPUTER_ICONS)[number];

/** A computer's mark: its color, and an icon when chosen (otherwise its emoji). */
export interface ComputerIdentity { emoji: string; color: ComputerColor; icon?: ComputerIcon }

const MAIN_COMPUTER_ID = "computer:primary";
const MAIN_IDENTITY: ComputerIdentity = { emoji: "🐇", color: "violet" };

/** FNV-1a, so a computer's default identity is the same on every device and reload. */
function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick<T>(list: readonly T[], start: number, taken: ReadonlySet<T>): T {
  for (let offset = 0; offset < list.length; offset++) {
    const candidate = list[(start + offset) % list.length]!;
    if (!taken.has(candidate)) return candidate;
  }
  return list[start % list.length]!;
}

/**
 * Identities for the computers in use (requests/computer-identity-tabs.md). A computer the owner gave an icon and
 * color (`stored`, keyed by the same ids) keeps it and claims its color first. The rest get defaults: Main computer
 * is 🐇 violet; every other computer starts at the color and emoji its id hashes to and moves on only when that one
 * is taken, so colors stay distinct while there are colors left and a computer keeps its identity as others come and go.
 */
export function assignComputerIdentities(ids: readonly string[], stored?: ReadonlyMap<string, ComputerIdentity>): Map<string, ComputerIdentity> {
  const result = new Map<string, ComputerIdentity>();
  const colors = new Set<ComputerColor>();
  const emoji = new Set<string>();
  const unique = [...new Set(ids)];
  for (const id of unique) {
    const chosen = stored?.get(id);
    if (!chosen) continue;
    colors.add(chosen.color);
    if (!chosen.icon) emoji.add(chosen.emoji);
    result.set(id, chosen);
  }
  const ordered = unique.filter((id) => !result.has(id)).sort((a, b) => (a === MAIN_COMPUTER_ID ? -1 : b === MAIN_COMPUTER_ID ? 1 : 0));
  for (const id of ordered) {
    const identity = id === MAIN_COMPUTER_ID && !colors.has(MAIN_IDENTITY.color) ? MAIN_IDENTITY : (() => {
      const h = hash(id);
      const taken = new Set([...emoji, MAIN_IDENTITY.emoji]);
      return { color: pick(COMPUTER_COLORS, h % COMPUTER_COLORS.length, colors), emoji: pick(COMPUTER_EMOJI, (h >>> 3) % COMPUTER_EMOJI.length, taken) };
    })();
    colors.add(identity.color);
    emoji.add(identity.emoji);
    result.set(id, identity);
  }
  return result;
}
