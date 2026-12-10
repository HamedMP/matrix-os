import { useMemo } from "react";
import { computerNameSuggestions, defaultComputerName, type ComputerNameTheme } from "@matrix-os/contracts/studio";
import { computerIdentityStore, setComputerName, useComputerIdentityState } from "../computers/computer-identity-store.js";
import type { SidebarComputerSource, SidebarSources } from "./sidebar-model.js";

/** The owner's name theme. The identity store keeps none yet; swap this for the owner's choice when it does. */
export const OWNER_COMPUTER_NAME_THEME: ComputerNameTheme = "plants";

/** Inline rename chips: this many Places, then this many theme words (orchestrator answer 2, Hamed 16:2x). */
const CHIP_PLACES = 3;
const CHIP_THEME_WORDS = 3;

/**
 * Hamed 15:3x / 16:2x: each host builds one SidebarSources object for the sidebar and the Inbox; every computer is
 * labelled here, once, with its display name (computerDisplayName): the owner's name, else its device name when it
 * means something, else a word from the owner's theme. Names are unique per owner and deterministic: the owner's names
 * are taken first, then defaults are assigned in source order, each one taken for the next. `defaultLabel` is the
 * smart default, so a rename that types it back clears the owner's name instead of saving the default.
 */
export function applyComputerNames<S extends Pick<SidebarSources, "computers">>(
  sources: S,
  customName: (computerId: string) => string | null,
  theme: ComputerNameTheme = OWNER_COMPUTER_NAME_THEME,
): S {
  const custom = sources.computers.map((computer) => customName(computer.id)?.trim() || null);
  const assigned: string[] = [];
  const computers = sources.computers.map((computer, index): SidebarComputerSource => {
    const taken = [...custom.filter((name, other): name is string => name !== null && other !== index), ...assigned];
    const defaultLabel = defaultComputerName({ deviceName: computer.deviceName ?? computer.label, machineId: computer.machineId ?? computer.id, theme, taken });
    const own = custom[index];
    if (!own) assigned.push(defaultLabel);
    return { ...computer, label: own ?? defaultLabel, defaultLabel };
  });
  return { ...sources, computers };
}

/** `applyComputerNames` against the live identity store; re-derives when a name changes. */
export function useNamedSidebarSources<S extends Pick<SidebarSources, "computers">>(sources: S): S {
  const snapshot = useComputerIdentityState();
  return useMemo(() => applyComputerNames(sources, (id) => computerIdentityStore.customName(id, snapshot)), [sources, snapshot]);
}

/** A host's computer list labelled with the sidebar's display names, so the sidebar's other parts name them alike. */
export function withSidebarComputerNames<C extends { id: string; label: string }>(computers: readonly C[], named: readonly Pick<SidebarComputerSource, "id" | "label">[]): C[] {
  const labels = new Map(named.map((computer) => [computer.id, computer.label]));
  return computers.map((computer) => {
    const label = labels.get(computer.id);
    return label && label !== computer.label ? { ...computer, label } : computer;
  });
}

/**
 * The sidebar rename's one chip row for a computer: the first free Places, then the first free theme words, skipping
 * the other computers' display names (this computer's own name stays offered).
 */
export function sidebarComputerNameChips(
  computers: readonly Pick<SidebarComputerSource, "id" | "label">[],
  computerId: string,
  theme: ComputerNameTheme = OWNER_COMPUTER_NAME_THEME,
): string[] {
  const taken = computers.filter((computer) => computer.id !== computerId).map((computer) => computer.label);
  const { places, theme: words } = computerNameSuggestions({ theme, taken, seed: computerId, count: CHIP_THEME_WORDS });
  return [...places.slice(0, CHIP_PLACES), ...words.slice(0, CHIP_THEME_WORDS)];
}

type RenameResult = Awaited<ReturnType<typeof setComputerName>>;
type RenameReason = Extract<RenameResult, { ok: false }>["reason"];

/** Every refusal the owner can act on; `stale` (the account changed mid-save) says nothing. */
const RENAME_ERRORS: Record<Exclude<RenameReason, "stale">, string> = {
  invalid: "Computer names are 1–64 characters, with no control characters.",
  conflict: "That name changed somewhere else. Try again.",
  unsupported: "That computer can't be renamed here yet.",
  failed: "Couldn't rename the computer. Try again.",
};

/**
 * The sidebar's inline computer rename, for both hosts: saves the name and tells the owner (app copy only, never a
 * server reason) when it didn't stick.
 */
export async function renameComputerFromSidebar(
  computerId: string,
  name: string,
  deps: {
    notify: (message: string) => void;
    /** The computer's default label: typing it back clears the owner's name (null), as Settings › Computers does. */
    defaultLabel?: string;
    save?: (computerId: string, name: string | null) => Promise<RenameResult>;
  },
): Promise<void> {
  const save = deps.save ?? setComputerName;
  try {
    const result = await save(computerId, deps.defaultLabel !== undefined && name.trim() === deps.defaultLabel ? null : name);
    if (result.ok || result.reason === "stale") return;
    deps.notify(RENAME_ERRORS[result.reason] ?? RENAME_ERRORS.failed);
  } catch (error) {
    console.warn("[studio] computer rename failed", error instanceof Error ? error.name : "unknown");
    deps.notify(RENAME_ERRORS.failed);
  }
}
