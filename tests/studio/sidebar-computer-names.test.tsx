// @vitest-environment jsdom
// Hamed 15:3x: computer names are easy to rename and show everywhere the sidebar names a computer. Both hosts build one
// SidebarSources object (sidebar + Inbox), so names are applied there once, from the identity store (fid-harness
// 63e9e5d38b), and the sidebar's inline rename saves through one shared helper.
// Faults detected: a saved name not reaching the sidebar/Inbox (rows still show the default label); a computer without
// an owner's name losing its default; a failed or refused rename passing silently, or showing a raw server reason.
import { describe, expect, it, vi } from "vitest";
import { applyComputerNames, renameComputerFromSidebar, type SidebarSources } from "@matrix-os/ui/studio";

const SOURCES: SidebarSources = {
  computers: [
    { id: "computer:primary", label: "Main computer", kind: "matrix", connection: "connected", terminals: [] },
    { id: "local", label: "This computer", kind: "local", connection: "connected", terminals: [] },
  ],
  now: 0,
} as SidebarSources;

describe("computer names in the sidebar sources", () => {
  it("replaces a computer's label with the owner's name and keeps the default otherwise", () => {
    const named = applyComputerNames(SOURCES, (id, fallback) => (id === "local" ? "Hamed's laptop" : fallback));
    expect(named.computers.map((computer) => computer.label)).toEqual(["Main computer", "Hamed's laptop"]);
    expect(named.computers[0]).toBe(SOURCES.computers[0]);
  });

  it("returns the same object when no name changes anything", () => {
    expect(applyComputerNames(SOURCES, (_id, fallback) => fallback)).toBe(SOURCES);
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
