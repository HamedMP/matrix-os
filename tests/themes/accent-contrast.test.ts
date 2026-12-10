import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createThemeStore, ThemeAccentRejectedError } from "../../packages/gateway/src/themes/apply";

let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); home = ""; });
async function store() {
  home = await mkdtemp(join(tmpdir(), "accent-"));
  await mkdir(join(home, "system"), { recursive: true });
  return createThemeStore(home);
}

// Codex P1: the API stored any hex accent, even one no text colour can be read on.
describe("accent contrast on the server", () => {
  it("refuses an accent no foreground can be read on, and leaves theme.json unchanged", async () => {
    const themes = await store();
    await expect(themes.apply({ baseRevision: 0, accent: "#777777" })).rejects.toBeInstanceOf(ThemeAccentRejectedError);
    await expect(readFile(join(home, "system", "theme.json"), "utf8")).rejects.toThrow();
  });

  it("rejects an unreadable override even when the file defines readable primary tokens", async () => {
    const themes = await store();
    await mkdir(join(home, "system", "themes"));
    await writeFile(join(home, "system", "themes", "custom.json"), JSON.stringify({
      schemaVersion: 1, id: "custom", name: "Custom", base: "light",
      tokens: { primary: "#111111", primaryForeground: "#ffffff" },
    }));
    await themes.apply({ baseRevision: 0, themeId: "file:custom" });
    await expect(themes.apply({ baseRevision: 1, accent: "#777777" })).rejects.toMatchObject({
      name: "ThemeAccentRejectedError", pair: "chrome.primaryForeground/primary", ratio: 4.47,
    });
    expect(await themes.active()).toMatchObject({ revision: 1, accent: null });
  });

  it("accepts a readable accent", async () => {
    const themes = await store();
    await expect(themes.apply({ baseRevision: 0, accent: "#2563eb" })).resolves.toMatchObject({ accent: "#2563eb" });
  });

  it.each(["light", "dark", "system"] as const)("accepts every explicit accent preset in %s mode", async (mode) => {
    const { ACCENT_SWATCHES } = await import("@matrix-os/contracts/theme-file");
    const { assertReadableAccent } = await import("../../packages/gateway/src/themes/apply");
    const [, ...overrides] = ACCENT_SWATCHES;
    for (const accent of overrides) expect(() => assertReadableAccent(accent, null, mode), accent).not.toThrow();
  });

  it("checks the accent against every base the owner can see", async () => {
    const themes = await store();
    // Fine on a fixed dark mode, but "system" also shows the light base.
    await themes.apply({ baseRevision: 0, mode: "dark" });
    await expect(themes.apply({ baseRevision: 1, accent: "#2563eb" })).resolves.toMatchObject({ accent: "#2563eb" });
  });
});
