import { useMemo } from "react";
import { computerNameSuggestions, DEFAULT_COMPUTER_NAME_THEME, type ComputerNameTheme } from "@matrix-os/contracts/studio";
import { computerIdentityStore, setComputerName, useComputerIdentityState } from "../computers/computer-identity-store.js";
import type { SidebarComputerSource, SidebarSources } from "./sidebar-model.js";

/** Inline rename chips: this many Places, then this many theme words (orchestrator answer 2, Hamed 16:2x). */
const CHIP_PLACES = 3;
const CHIP_THEME_WORDS = 3;

/** How the sidebar asks for names: the identity store's resolver (`identityStoreNames`), or a fake in tests. */
export interface ComputerNameResolver {
  /** The display name: the owner's name, else the smart default. */
  nameOf(computerId: string, deviceName: string): string;
  /** The smart default, ignoring the owner's own name (so typing it back clears the name). */
  defaultNameOf(computerId: string, deviceName: string): string;
}

/** The identity store as the ONE name resolver (fid-harness: nameOf / defaultNameOf over the published device names). */
export function identityStoreNames(snapshot: ReturnType<typeof computerIdentityStore.getSnapshot>): ComputerNameResolver {
  return {
    nameOf: (id, deviceName) => computerIdentityStore.nameOf(id, deviceName, snapshot),
    defaultNameOf: (id, deviceName) => computerIdentityStore.defaultNameOf(id, deviceName, snapshot),
  };
}

/**
 * Hamed 15:3x / 16:2x: each host builds one SidebarSources object for the sidebar and the Inbox; every computer is
 * labelled here, once, by the identity store (asked with its device name, else its host label). The default-name rules
 * (device name when meaningful, else a theme word, unique per owner) live in the store, so the sidebar, the Inbox, the
 * picker and Settings can never disagree. `defaultLabel` feeds the rename's "type the default back clears it" rule.
 */
export function applyComputerNames<S extends Pick<SidebarSources, "computers">>(sources: S, names: ComputerNameResolver): S {
  const computers = sources.computers.map((computer): SidebarComputerSource => {
    const deviceName = computer.deviceName ?? computer.label;
    return { ...computer, label: names.nameOf(computer.id, deviceName), defaultLabel: names.defaultNameOf(computer.id, deviceName) };
  });
  return { ...sources, computers };
}

/** `applyComputerNames` against the live identity store; re-derives when a name, the theme or the known list changes. */
export function useNamedSidebarSources<S extends Pick<SidebarSources, "computers">>(sources: S): S {
  const snapshot = useComputerIdentityState();
  return useMemo(() => applyComputerNames(sources, identityStoreNames(snapshot)), [sources, snapshot]);
}

/**
 * A host's tree computers labelled with the sidebar's display names, keeping each one's device name: StudioSidebar
 * publishes the device names to the identity store (its `known` list), which resolves every display name from them.
 */
export function withSidebarComputerNames<C extends { id: string; label: string; deviceName?: string }>(
  computers: readonly C[],
  named: readonly Pick<SidebarComputerSource, "id" | "label" | "deviceName">[],
): C[] {
  const byId = new Map(named.map((computer) => [computer.id, computer]));
  return computers.map((computer) => {
    const entry = byId.get(computer.id);
    if (!entry) return computer;
    const deviceName = computer.deviceName ?? entry.deviceName ?? computer.label;
    return entry.label === computer.label && deviceName === computer.deviceName ? computer : { ...computer, label: entry.label, deviceName };
  });
}

/**
 * The sidebar rename's one chip row for a computer: the first free Places, then the first free theme words, skipping
 * the other computers' display names (this computer's own name stays offered).
 */
export function sidebarComputerNameChips(
  computers: readonly Pick<SidebarComputerSource, "id" | "label">[],
  computerId: string,
  theme: ComputerNameTheme = DEFAULT_COMPUTER_NAME_THEME,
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
