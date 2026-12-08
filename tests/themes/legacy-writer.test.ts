import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createThemeStore, ThemeConflictError, writeLegacyTheme } from "../../packages/gateway/src/themes/apply";

let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); home = ""; });

// Codex P1: the legacy Appearance writer replaced theme.json, dropping the data theme and resetting the revision.
describe("the legacy theme writer and themes.apply", () => {
  it("keeps the theme store's fields, bumps the revision, and so refuses a stale apply", async () => {
    home = await mkdtemp(join(tmpdir(), "legacy-theme-"));
    await mkdir(join(home, "system", "themes"), { recursive: true });
    await writeFile(join(home, "system", "themes", "sunset.json"), JSON.stringify({ schemaVersion: 1, id: "sunset", name: "Sunset", base: "light", canvas: "#fbf6ef", accent: "#c2410c" }));
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, themeId: "file:sunset", accent: "#2563eb" });
    const before = await store.active();
    expect(before.revision).toBe(1);

    // The old Appearance screen sends a whole document without the new fields.
    await writeLegacyTheme(home, { name: "custom", fonts: { mono: "JetBrains Mono" }, colors: { background: "#ffffff" } });
    const json = JSON.parse(await readFile(join(home, "system", "theme.json"), "utf8"));
    expect(json).toMatchObject({ revision: 2, fonts: { mono: "JetBrains Mono" }, appearance: { themeId: "file:sunset", accent: "#2563eb" }, dataTheme: { id: "sunset" } });

    await expect(store.apply({ baseRevision: before.revision, mode: "dark" })).rejects.toBeInstanceOf(ThemeConflictError);
    await expect(store.apply({ baseRevision: 2, mode: "dark" })).resolves.toMatchObject({ revision: 3 });
  });

  it("keeps the newer theme and accent when an old tab sends its entire appearance", async () => {
    home = await mkdtemp(join(tmpdir(), "legacy-theme-"));
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, themeId: "matrix", mode: "light", accent: "#2563eb" });
    const stale = JSON.parse(await readFile(join(home, "system", "theme.json"), "utf8"));
    await store.apply({ baseRevision: 1, themeId: "forest", mode: "dark", accent: "#7c3aed" });
    await writeLegacyTheme(home, { ...stale, appearance: { ...stale.appearance, fontId: "inter" } });
    expect(await store.active()).toMatchObject({ themeId: "forest", mode: "dark", accent: "#7c3aed" });
    expect(JSON.parse(await readFile(join(home, "system", "theme.json"), "utf8")).appearance.fontId).toBe("inter");
  });

  it("rejects a stale change to the same appearance field", async () => {
    home = await mkdtemp(join(tmpdir(), "legacy-theme-"));
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, mode: "light" });
    await store.apply({ baseRevision: 1, mode: "dark" });
    await expect(writeLegacyTheme(home, {
      baseRevision: 1, appearance: { mode: "system" },
    })).rejects.toMatchObject({ name: "ThemeConflictError", latestRevision: 2 });
    expect(await store.active()).toMatchObject({ mode: "dark", revision: 2 });
  });

  it("orders legacy writes with store writes on the same file", async () => {
    home = await mkdtemp(join(tmpdir(), "legacy-theme-"));
    await mkdir(join(home, "system"), { recursive: true });
    const store = createThemeStore(home);
    // The legacy write is queued first, so the apply sees revision 1.
    await Promise.all([writeLegacyTheme(home, { name: "a" }), store.apply({ baseRevision: 1, mode: "dark" })]);
    const json = JSON.parse(await readFile(join(home, "system", "theme.json"), "utf8"));
    expect(json.revision).toBe(2);
    expect(json.appearance.mode).toBe("dark");
  });
});
