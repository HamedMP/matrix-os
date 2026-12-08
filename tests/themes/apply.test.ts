import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildWebTheme } from "@matrix-os/brand/themes/web-theme";
import { normalizeAppearance } from "@matrix-os/brand/themes/preferences";
import { ThemeConflictError, ThemeRejectedError, createThemeStore, writeLegacyTheme } from "../../packages/gateway/src/themes/apply";
import { listThemes } from "../../packages/gateway/src/themes/catalog";

let home = "";
const themeFile = (name: string, body: unknown) => writeFile(join(home, "system/themes", `${name}.json`), JSON.stringify(body));
const sunset = { schemaVersion: 1, id: "sunset", name: "Sunset file", base: "light", canvas: "#fbf0e8", accent: "#b4441f" };

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "themes-"));
  await mkdir(join(home, "system/themes"), { recursive: true });
  // The shipped template, with the legacy fields a previous bundle wrote.
  await writeFile(join(home, "system/theme.json"), JSON.stringify({ name: "matrix", mode: "light", style: "winxp", appearance: { mode: "light", themeId: "matrix", fontId: "geist", monoFontId: "jetbrains", customTheme: null }, colors: { background: "#fafafa" } }));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe("theme catalog", () => {
  it("lists built-ins and a dropped file at once, with the File source", async () => {
    expect((await listThemes(home)).items.filter((t) => t.source === "file")).toEqual([]);
    await themeFile("sunset", sunset);
    const file = (await listThemes(home)).items.find((t) => t.id === "file:sunset");
    expect(file).toMatchObject({ name: "Sunset file", source: "file", status: "ok", preview: { background: "#fbf0e8", accent: "#b4441f" } });
  });

  // Fault: an unreadable or hostile file blanks the page, or a symlink reads outside the folder.
  it("rejects low contrast with its pair, marks invalid files, and ignores symlinks", async () => {
    await themeFile("murky", { ...sunset, id: "murky", canvas: "#3a3a3a" });
    await writeFile(join(home, "system/themes/broken.json"), "{");
    await writeFile(join(home, "outside.json"), JSON.stringify(sunset));
    await symlink(join(home, "outside.json"), join(home, "system/themes/linked.json"));
    const list = await listThemes(home);
    expect(list.items.find((t) => t.id === "file:murky")).toMatchObject({ status: "rejected", rejection: { reason: "contrast", pair: "chrome.foreground/background" } });
    expect(list.items.find((t) => t.id === "file:broken")).toMatchObject({ status: "rejected", rejection: { reason: "invalid" } });
    expect(list.items.some((t) => t.id === "file:linked")).toBe(false);
  });

  it("filters by layer for the terminal gallery", async () => {
    await themeFile("plain", sunset);
    await themeFile("term", { ...sunset, id: "term", terminal: { foreground: "#111111", background: "#fbf0e8" } });
    const ids = (await listThemes(home, { has: "terminal" })).items.map((t) => t.id);
    expect(ids).toContain("file:term");
    expect(ids).not.toContain("file:plain");
  });
});

describe("themes.apply", () => {
  it.each([
    { mode: "light", name: "my-palette" },
    { mode: "dark", name: undefined },
  ])("preserves the legacy $mode palette and fonts after a mode-only Studio write", async ({ mode, name }) => {
    const path = join(home, "system/theme.json");
    const colors = { background: "#839ba3", card: "#a7bdc2", foreground: "#101010", primary: "#335566" };
    const fonts = { sans: "Inter", mono: "ui-monospace" };
    await writeFile(path, JSON.stringify({ name, mode, colors, fonts }));

    await createThemeStore(home).apply({ baseRevision: 0, mode: "system" });

    const saved = JSON.parse(await readFile(path, "utf8"));
    const web = buildWebTheme(normalizeAppearance(saved.appearance), mode === "dark");
    expect(web.colors).toMatchObject(colors);
    expect(web.appearance).toMatchObject({ mode: "system", fontId: "inter", monoFontId: "system" });
    expect(saved).toMatchObject({ revision: 1, colors, fonts });
    await expect(writeLegacyTheme(home, { baseRevision: 0, appearance: { fontId: "serif" } }))
      .resolves.toMatchObject({ appearance: { mode: "system", fontId: "serif" } });
  });

  it("writes appearance with a revision, keeps other fields, and leaves no temp files", async () => {
    const store = createThemeStore(home);
    expect(await store.active()).toMatchObject({ themeId: "matrix", mode: "light", accent: null, revision: 0, fellBack: false });
    const applied = await store.apply({ baseRevision: 0, themeId: "midnight", mode: "dark", accent: "#7c94ff" });
    expect(applied).toMatchObject({ themeId: "midnight", mode: "dark", accent: "#7c94ff", revision: 1 });
    const json = JSON.parse(await readFile(join(home, "system/theme.json"), "utf8"));
    expect(json).toMatchObject({ revision: 1, style: "winxp", appearance: { themeId: "midnight", mode: "dark", accent: "#7c94ff", fontId: "geist" }, colors: { background: "#fafafa" } });
    expect((await readdir(join(home, "system"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  // Fault: two devices apply at once and one silently wins.
  it("refuses a stale revision and serializes concurrent applies", async () => {
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, themeId: "paper" });
    await expect(store.apply({ baseRevision: 0, themeId: "forest" })).rejects.toBeInstanceOf(ThemeConflictError);
    const results = await Promise.allSettled([store.apply({ baseRevision: 1, mode: "dark" }), store.apply({ baseRevision: 1, mode: "light" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("applies a file theme, and falls back to Matrix (visibly) when the file is deleted", async () => {
    await themeFile("sunset", sunset);
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, themeId: "file:sunset" });
    expect(JSON.parse(await readFile(join(home, "system/theme.json"), "utf8")).dataTheme).toMatchObject({ canvas: "#fbf0e8" });
    expect(await store.active()).toMatchObject({ themeId: "file:sunset", fellBack: false });
    await unlink(join(home, "system/themes/sunset.json"));
    expect(await store.active()).toMatchObject({ themeId: "matrix", fellBack: true });
  });

  it("refuses unknown, rejected and app themes without writing", async () => {
    await themeFile("murky", { ...sunset, id: "murky", canvas: "#3a3a3a" });
    const store = createThemeStore(home);
    for (const themeId of ["file:murky", "file:missing", "nope", "app:x.y"]) {
      await expect(store.apply({ baseRevision: 0, themeId }), themeId).rejects.toBeInstanceOf(ThemeRejectedError);
    }
    expect((await store.active()).revision).toBe(0);
  });

  it("applies each of the eleven older built-ins", async () => {
    const store = createThemeStore(home);
    let revision = 0;
    for (const id of ["matrix", "operator", "matrix-neon", "true-black", "one-dark", "dracula", "nord", "gruvbox", "rose-pine", "kanagawa", "vscode"]) {
      revision = (await store.apply({ baseRevision: revision, themeId: id })).revision;
    }
    expect(revision).toBe(11);
  });
});
