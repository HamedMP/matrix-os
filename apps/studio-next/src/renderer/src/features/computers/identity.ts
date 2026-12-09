import { COMPUTER_COLORS, type ComputerIdentity } from "@matrix-os/studio-ui";
import type { StudioComputer } from "@/platform/computers";
import { useComputersStore } from "@/platform/use-computers";

/**
 * Section 89 identity the person chose (Icon and color picker, `3435:237701`). Stored on this device
 * until the platform stores computer identity (missing: an owner route to save emoji + colour per
 * runtime slot). Applied to the shared computers store, so tabs, the status bar and the sidebar follow.
 */
const KEY = "studio-next.computers.identity";
const MAX = 64;

export const PICKER_EMOJI = ["🐇", "🦊", "🐙", "🦉", "🐝", "🐢", "🦋", "🐳", "🦩", "🐧", "🦔", "🐸", "🌵", "🍄", "🪐", "⚡", "🔥", "🌊", "🍋", "🍉", "🎲", "🚀", "🌙", "🧊"] as const;

export function parseOverrides(raw: string | null): Record<string, ComputerIdentity> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, ComputerIdentity> = {};
    for (const [slot, value] of Object.entries(parsed).slice(0, MAX)) {
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(slot) || !value || typeof value !== "object") continue;
      const { emoji, color } = value as { emoji?: unknown; color?: unknown };
      if (typeof emoji === "string" && (PICKER_EMOJI as readonly string[]).includes(emoji) && typeof color === "string" && (COMPUTER_COLORS as readonly string[]).includes(color)) {
        out[slot] = { emoji, color: color as ComputerIdentity["color"] };
      }
    }
    return out;
  } catch (error: unknown) {
    console.warn("[computers] identity overrides unreadable", error instanceof Error ? error.name : "unknown");
    return {};
  }
}

/** Computers with chosen identities applied; the same array when nothing changes (no store loop). */
export function applyOverrides(computers: StudioComputer[], overrides: Record<string, ComputerIdentity>): StudioComputer[] {
  let changed = false;
  const next = computers.map((computer) => {
    const chosen = overrides[computer.slot];
    if (!chosen || (chosen.emoji === computer.identity.emoji && chosen.color === computer.identity.color)) return computer;
    changed = true;
    return { ...computer, identity: chosen };
  });
  return changed ? next : computers;
}

function read(): Record<string, ComputerIdentity> {
  try {
    return parseOverrides(localStorage.getItem(KEY));
  } catch (error: unknown) {
    console.warn("[computers] identity storage unavailable", error instanceof Error ? error.name : "unknown");
    return {};
  }
}

let overrides: Record<string, ComputerIdentity> = typeof localStorage === "undefined" ? {} : read();
const sync = () => {
  const state = useComputersStore.getState();
  const next = applyOverrides(state.computers, overrides);
  if (next !== state.computers) useComputersStore.setState({ computers: next });
};
if (typeof window !== "undefined") {
  useComputersStore.subscribe(sync);
  sync();
}

/** True when the person picked this computer's identity (the card then shows its mark). */
export function identityChosen(slot: string): boolean {
  return slot in overrides;
}

/** Saves (or with `null`, clears back to Auto) the identity of one computer. */
export function setIdentity(slot: string, identity: ComputerIdentity | null, auto: ComputerIdentity): void {
  const next = { ...overrides };
  if (identity) next[slot] = identity;
  else delete next[slot];
  overrides = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch (error: unknown) {
    console.warn("[computers] identity not saved", error instanceof Error ? error.name : "unknown");
  }
  const state = useComputersStore.getState();
  useComputersStore.setState({ computers: state.computers.map((computer) => (computer.slot === slot ? { ...computer, identity: identity ?? auto } : computer)) });
}
