// @vitest-environment jsdom
// Hamed 15:3x: computer names are easy to rename and show everywhere the sidebar names a computer. Both hosts build one
// SidebarSources object (sidebar + Inbox), so names are applied there once, from the identity store (fid-harness
// 63e9e5d38b), and the sidebar's inline rename saves through one shared helper.
// Faults detected: a saved name not reaching the sidebar/Inbox (rows still show the default label); a computer without
// an owner's name losing its default; a failed or refused rename passing silently, or showing a raw server reason.
import { describe, expect, it, vi } from "vitest";
import { COMPUTER_NAME_THEMES, defaultComputerName } from "@matrix-os/contracts/studio";
import {
  applyComputerNames, OWNER_COMPUTER_NAME_THEME, renameComputerFromSidebar, sidebarComputerNameChips, type SidebarComputerSource, type SidebarSources,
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
const NO_NAMES = () => null;
const PLANTS = COMPUTER_NAME_THEMES.plants.words;

describe("computer names in the sidebar sources", () => {
  it("replaces a computer's label with the owner's name and keeps the default otherwise", () => {
    const named = applyComputerNames(SOURCES, (id) => (id === "local" ? "Hamed's laptop" : null));
    expect(named.computers.map((computer) => computer.label)).toEqual(["Main computer", "Hamed's laptop"]);
  });
});

// Hamed 16:2x: a computer's label everywhere is computerDisplayName: the owner's name, else its device name when it
// means something, else a friendly word from the owner's theme; names are unique per owner.
// Faults detected: a raw cloud hostname shown as the name; two computers showing the same default; a custom name not
// counting as taken (a default duplicates it); defaults that depend on render order instead of source order; the
// rename saving the device default as a custom name.
describe("smart default computer names", () => {
  it("the owner's theme is plants until the identity store keeps one", () => {
    expect(OWNER_COMPUTER_NAME_THEME).toBe("plants");
  });

  it("a meaningful device name is the default; .local is dropped", () => {
    const named = applyComputerNames(sources(source("local", "This computer", { kind: "local", deviceName: "Hamed-MacBook-Pro.local", machineId: "local" })), NO_NAMES);
    expect(named.computers[0]).toMatchObject({ label: "Hamed-MacBook-Pro", defaultLabel: "Hamed-MacBook-Pro" });
  });

  it("a generic device name gets the themed word for its machine id", () => {
    const named = applyComputerNames(sources(source("ssh:ubuntu-4gb-hel1-1", "ubuntu-4gb-hel1-1", { deviceName: "ubuntu-4gb-hel1-1" })), NO_NAMES);
    const expected = defaultComputerName({ deviceName: "ubuntu-4gb-hel1-1", machineId: "ssh:ubuntu-4gb-hel1-1", theme: "plants", taken: [] });
    expect(PLANTS).toContain(expected);
    expect(named.computers[0]).toMatchObject({ label: expected, defaultLabel: expected });
  });

  it("the Main computer keeps its name", () => {
    const named = applyComputerNames(sources(source("computer:primary", "Main computer", { kind: "matrix", deviceName: "Main computer" })), NO_NAMES);
    expect(named.computers[0]!.label).toBe("Main computer");
  });

  it("a duplicate device name: the first in source order keeps it, the next gets a theme word", () => {
    const named = applyComputerNames(sources(source("node:a", "Workstation", { deviceName: "Workstation" }), source("node:b", "Workstation", { deviceName: "Workstation" })), NO_NAMES);
    expect(named.computers[0]!.label).toBe("Workstation");
    expect(named.computers[1]!.label).toBe(defaultComputerName({ deviceName: "Workstation", machineId: "node:b", theme: "plants", taken: ["Workstation"] }));
    expect(PLANTS).toContain(named.computers[1]!.label);
  });

  it("defaults are unique in source order: each one counts as taken for the next", () => {
    const named = applyComputerNames(sources(source("node:a", "ubuntu", { deviceName: "ubuntu" }), source("node:b", "ubuntu", { deviceName: "ubuntu" })), NO_NAMES);
    const first = defaultComputerName({ deviceName: "ubuntu", machineId: "node:a", theme: "plants", taken: [] });
    expect(named.computers[0]!.label).toBe(first);
    expect(named.computers[1]!.label).toBe(defaultComputerName({ deviceName: "ubuntu", machineId: "node:b", theme: "plants", taken: [first] }));
    expect(named.computers[1]!.label).not.toBe(first);
  });

  it("the owner's names win and count as taken before any default, even a later computer's", () => {
    const word = defaultComputerName({ deviceName: "ubuntu", machineId: "node:a", theme: "plants", taken: [] });
    const named = applyComputerNames(sources(source("node:a", "ubuntu", { deviceName: "ubuntu" }), source("node:b", "box", { deviceName: "box" })), (id) => (id === "node:b" ? word : null));
    expect(named.computers[1]!.label).toBe(word);
    expect(named.computers[0]!.label).not.toBe(word);
    expect(named.computers[0]!.label).toBe(defaultComputerName({ deviceName: "ubuntu", machineId: "node:a", theme: "plants", taken: [word] }));
  });

  it("without a device name the host label is the device name, and the id is the machine id", () => {
    const named = applyComputerNames(sources(source("ssh:devbox", "devbox")), NO_NAMES);
    expect(named.computers[0]!.label).toBe("devbox");
  });

  it("typing the smart default back saves null; the host label is not the default any more", async () => {
    const named = applyComputerNames(sources(source("local", "This computer", { kind: "local", deviceName: "Hamed-MacBook-Pro" })), (id) => (id === "local" ? "Desk" : null));
    const defaultLabel = named.computers[0]!.defaultLabel;
    expect(defaultLabel).toBe("Hamed-MacBook-Pro");
    const save = vi.fn(async () => ({ ok: true as const }));
    await renameComputerFromSidebar("local", "Hamed-MacBook-Pro", { save, notify: vi.fn(), defaultLabel });
    expect(save).toHaveBeenLastCalledWith("local", null);
    await renameComputerFromSidebar("local", "This computer", { save, notify: vi.fn(), defaultLabel });
    expect(save).toHaveBeenLastCalledWith("local", "This computer");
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
