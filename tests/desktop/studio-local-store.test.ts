// Outcome: Studio's on/off state and layout survive an Electron restart, while an older build that
// only knows Desktop/Canvas never sees "studio" in desktopShell. Faults detected: Studio written into
// desktopShell.mode (breaks downgrade), studioShell not round-tripping, a corrupt value crashing boot.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_STUDIO_LAYOUT_PREFS } from "@matrix-os/contracts/studio";
import { createLocalStore } from "@desktop/main/persistence/local-store";

const dir = () => mkdtemp(join(tmpdir(), "studio-store-"));

describe("Studio local state", () => {
  it("desktopShell.mode still rejects studio", async () => {
    const store = createLocalStore({ dir: await dir() });
    await expect(store.setUnknown("desktopShell", { mode: "studio" })).rejects.toThrow();
  });

  it("studioShell round-trips with layout", async () => {
    const store = createLocalStore({ dir: await dir() });
    const value = { version: 1 as const, active: true, lastNonStudioView: "canvas" as const, layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarWidth: 300 } };
    await store.set("studioShell", value);
    expect(await store.get("studioShell")).toEqual(value);
  });

  it("an invalid stored studioShell reads as absent, so the shell boots with defaults", async () => {
    const root = await dir();
    const store = createLocalStore({ dir: root });
    await store.set("firstRun", { version: 1, completed: false, choice: null, facts: [] });
    const file = (await import("node:fs/promises")).readFile;
    const path = join(root, "state.json");
    const raw = JSON.parse(await file(path, "utf8").catch(() => "{}"));
    raw.studioShell = { version: 1, active: "yes" };
    await writeFile(path, JSON.stringify(raw));
    const reopened = createLocalStore({ dir: root });
    expect(await reopened.get("studioShell")).toBeNull();
    expect(await reopened.get("firstRun")).toMatchObject({ completed: false });
  });
});
