// @vitest-environment jsdom
// Hamed 15:3x: computer names are easy to rename and show everywhere the sidebar names a computer. Both hosts build one
// SidebarSources object (sidebar + Inbox), so names are applied there once, from the identity store (fid-harness
// 63e9e5d38b), and the sidebar's inline rename saves through one shared helper.
// Faults detected: a saved name not reaching the sidebar/Inbox (rows still show the default label); a computer without
// an owner's name losing its default; a failed or refused rename passing silently, or showing a raw server reason.
import { describe, expect, it, vi } from "vitest";
import { COMPUTER_NAME_THEMES } from "@matrix-os/contracts/studio";
import {
  applyComputerNames, computerIdentityStore, identityStoreNames, renameComputerFromSidebar, sidebarComputerNameChips, withSidebarComputerNames,
  type SidebarComputerSource, type SidebarSources,
} from "@matrix-os/ui/studio";

const SOURCES: SidebarSources = {
  computers: [
    { id: "computer:primary", label: "Main computer", kind: "matrix", connection: "connected", terminals: [] },
    { id: "local", label: "This computer", kind: "local", connection: "connected", terminals: [] },
  ],
  now: 0,
} as SidebarSources;

const source = (id: string, label: string, extra: Partial<SidebarComputerSource> = {}): SidebarComputerSource =>
  ({ id, label, kind: "ssh", connection: "connected", projects: [], terminals: [], ...extra });
const sources = (...computers: SidebarComputerSource[]): SidebarSources => ({ computers, now: 0 });
const PLANTS = COMPUTER_NAME_THEMES.plants.words;

// Hamed 15:3x / 16:2x: one resolver. The identity store (fid-harness) resolves every computer's display name and smart
// default (nameOf / defaultNameOf over the device names the sidebar publishes); the sidebar only asks it, so the sidebar,
// the Inbox, the picker and Settings can never name a computer differently. The default-name rules themselves are the
// store's (and its tests').
// Faults detected: the sidebar computing its own defaults (diverging from the store on duplicates); the label or default
// read with the host label instead of the device name; the rename's "type the default back" using a stale default.
const RESOLVER = {
  nameOf: (id: string, fallback: string) => (id === "local" ? "Desk" : `${fallback}*`),
  defaultNameOf: (id: string, fallback: string) => `${fallback}*`,
};

describe("computer names in the sidebar sources", () => {
  it("labels each computer with the store's name and default, asked with its device name (else the host label)", () => {
    const named = applyComputerNames(sources(
      source("local", "This computer", { kind: "local", deviceName: "Hamed-MacBook-Pro" }),
      source("ssh:devbox", "devbox"),
    ), RESOLVER);
    expect(named.computers.map((computer) => [computer.label, computer.defaultLabel])).toEqual([["Desk", "Hamed-MacBook-Pro*"], ["devbox*", "devbox*"]]);
  });

  it("agrees with the real store on duplicates, because it is the store", () => {
    const known = [
      { id: "node:a", name: "ubuntu" }, { id: "node:b", name: "ubuntu" }, { id: "computer:primary", name: "Main computer" },
    ];
    computerIdentityStore.setKnown(known);
    const snapshot = computerIdentityStore.getSnapshot();
    const named = applyComputerNames(sources(...known.map((entry) => source(entry.id, entry.name, { deviceName: entry.name }))), identityStoreNames(snapshot));
    expect(named.computers.map((computer) => computer.label)).toEqual(known.map((entry) => computerIdentityStore.nameOf(entry.id, entry.name, snapshot)));
    expect(new Set(named.computers.map((computer) => computer.label)).size).toBe(3);
    expect(named.computers.find((computer) => computer.id === "computer:primary")!.label).toBe("Main computer");
  });

  it("typing the smart default back saves null", async () => {
    const named = applyComputerNames(sources(source("local", "This computer", { kind: "local", deviceName: "Hamed-MacBook-Pro" })), RESOLVER);
    const save = vi.fn(async () => ({ ok: true as const }));
    await renameComputerFromSidebar("local", "Hamed-MacBook-Pro*", { save, notify: vi.fn(), defaultLabel: named.computers[0]!.defaultLabel });
    expect(save).toHaveBeenLastCalledWith("local", null);
  });

  it("the host's tree computers keep their device name for the store and show the display name", () => {
    const named = applyComputerNames(sources(source("local", "This computer", { kind: "local", deviceName: "Hamed-MacBook-Pro" })), RESOLVER);
    const [tree] = withSidebarComputerNames([{ id: "local", label: "This computer", kind: "local" as const, connection: "connected" as const, projects: [] }], named.computers);
    expect(tree).toMatchObject({ label: "Desk", deviceName: "Hamed-MacBook-Pro" });
  });
});

// Hamed 16:2x (orchestrator answer 2): the sidebar's inline rename offers one compact chip row: 3 Places + 3 theme
// words, skipping the other computers' names. Faults detected: more or fewer chips; a taken name offered; the
// computer's own name hidden from itself.
describe("sidebarComputerNameChips", () => {
  it("3 places then 3 theme words", () => {
    const chips = sidebarComputerNameChips([source("local", "Hamed-MacBook-Pro")], "local");
    expect(chips).toHaveLength(6);
    expect(chips.slice(0, 3)).toEqual(["Home", "Work", "Studio"]);
    chips.slice(3).forEach((word) => expect(PLANTS).toContain(word));
  });

  it("skips the other computers' names, but not this computer's own", () => {
    const all = sidebarComputerNameChips([source("local", "Home")], "local");
    expect(all[0]).toBe("Home");
    const firstWord = all[3]!;
    const chips = sidebarComputerNameChips([source("local", "Home"), source("node:a", "work"), source("node:b", firstWord)], "local");
    expect(chips.slice(0, 3)).toEqual(["Home", "Studio", "Office"]);
    expect(chips.slice(3)).not.toContain(firstWord);
    expect(chips).toHaveLength(6);
  });
});

describe("renameComputerFromSidebar", () => {
  it("saves through the store and stays quiet on success", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    const notify = vi.fn();
    await renameComputerFromSidebar("local", "Hamed's laptop", { save, notify });
    expect(save).toHaveBeenCalledWith("local", "Hamed's laptop");
    expect(notify).not.toHaveBeenCalled();
  });

  // fid-settings' shared rule (one identity name across sidebar, picker and Settings): typing the default label back
  // clears the owner's name (null) instead of saving the default as a custom name.
  it("typing the computer's default label back restores the default (saves null)", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    await renameComputerFromSidebar("computer:primary", "Main computer", { save, notify: vi.fn(), defaultLabel: "Main computer" });
    expect(save).toHaveBeenCalledWith("computer:primary", null);
  });

  it("says what went wrong in app copy for each refusal", async () => {
    const notify = vi.fn();
    for (const reason of ["invalid", "conflict", "unsupported", "failed"] as const) {
      await renameComputerFromSidebar("computer:primary", "x", { save: async () => ({ ok: false, reason }), notify });
    }
    expect(notify.mock.calls.map(([message]) => message)).toEqual([
      "Computer names are 1–64 characters, with no control characters.",
      "That name changed somewhere else. Try again.",
      "That computer can't be renamed here yet.",
      "Couldn't rename the computer. Try again.",
    ]);
  });

  // fid-harness 7e1a5f5486: the account changed while the save was in flight; nothing for this owner to act on.
  it("a stale save (the account changed mid-save) shows nothing", async () => {
    const notify = vi.fn();
    await renameComputerFromSidebar("computer:primary", "x", { save: async () => ({ ok: false, reason: "stale" as const }), notify });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a thrown save reports the generic failure", async () => {
    const notify = vi.fn();
    await renameComputerFromSidebar("computer:primary", "x", { save: async () => { throw new Error("db down: 10.0.0.3"); }, notify });
    expect(notify).toHaveBeenCalledWith("Couldn't rename the computer. Try again.");
  });
});
