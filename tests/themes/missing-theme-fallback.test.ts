import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createThemeStore } from "../../packages/gateway/src/themes/apply";
import { normalizeTheme, takeThemeNotice } from "../../shell/src/hooks/useTheme";

let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); home = ""; });
async function withFileTheme() {
  home = await mkdtemp(join(tmpdir(), "themes-missing-"));
  await mkdir(join(home, "system", "themes"), { recursive: true });
  await writeFile(join(home, "system", "themes", "sunset.json"), JSON.stringify({ schemaVersion: 1, id: "sunset", name: "Sunset", base: "light", canvas: "#fbf6ef", accent: "#c2410c" }));
  const store = createThemeStore(home);
  await store.apply({ baseRevision: 0, themeId: "file:sunset" });
  return store;
}

describe("a deleted applied theme (spec 2773 E7)", () => {
  // Fault: the deleted theme keeps showing from its copy in theme.json.
  it("falls back to Matrix in theme.json and leaves a notice", async () => {
    const store = await withFileTheme();
    expect(await store.fallBackIfMissing()).toBe(false);
    await rm(join(home, "system", "themes", "sunset.json"));
    expect(await store.fallBackIfMissing()).toBe(true);
    const json = JSON.parse(await readFile(join(home, "system", "theme.json"), "utf8"));
    expect(json).toMatchObject({ appearance: { themeId: "matrix" }, dataTheme: null, revision: 2, notice: { kind: "theme_missing", themeId: "file:sunset" } });
    expect(await store.fallBackIfMissing()).toBe(false);
    // Electron reads it from themes.active (WS-15).
    expect(await store.active()).toMatchObject({ themeId: "matrix", fellBack: false, notice: { kind: "theme_missing", themeId: "file:sunset" } });
  });

  it("shows the toast once, only while the notice is fresh", async () => {
    const now = Date.parse("2026-12-08T07:00:00Z");
    const theme = normalizeTheme({ name: "Matrix", appearance: { themeId: "matrix", mode: "light" }, notice: { kind: "theme_missing", at: "2026-12-08T06:59:00.000Z" } });
    expect(takeThemeNotice(theme, now)).toBe("Your theme file is gone, so Matrix is showing.");
    expect(takeThemeNotice(theme, now)).toBeNull();
    const old = normalizeTheme({ name: "Matrix", appearance: { themeId: "matrix", mode: "light" }, notice: { kind: "theme_missing", at: "2026-12-08T06:00:00.000Z" } });
    expect(takeThemeNotice(old, now)).toBeNull();
  });
});
