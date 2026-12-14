import { expect, it, vi } from "vite-plus/test";

import { createInterfaceStore, effectiveInterface, type PreferenceStorage } from "./interface";
import { copyName, copyTheme, themeSlug, uniqueThemeId } from "./naming";
import { matrix } from "./presets";

function memory(initial: string | null = null): PreferenceStorage & { contents: () => string | null } {
  let contents = initial;
  return {
    contents: () => contents,
    read: () => contents,
    write: (value) => {
      contents = value;
    },
  };
}

it("starts from defaults when storage is empty, corrupt or out of range", () => {
  for (const stored of [null, "{", JSON.stringify({ contrast: 9 }), JSON.stringify({ textSize: 40 })]) {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(createInterfaceStore(memory(stored)).getSnapshot()).toEqual({
      textSize: 13,
      statusBar: true,
      motion: "system",
    });
    warn.mockRestore();
  }
});

it("persists changes and notifies subscribers", () => {
  const storage = memory();
  const store = createInterfaceStore(storage);
  const listener = vi.fn();
  store.subscribe(listener);
  store.set({ contrast: 1.2, statusBar: false });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(createInterfaceStore(storage).getSnapshot()).toMatchObject({ contrast: 1.2, statusBar: false });
});

it("rejects values the engine cannot draw", () => {
  const store = createInterfaceStore(memory());
  expect(() => store.set({ translucency: 2 })).toThrow();
  expect(store.getSnapshot().translucency).toBeUndefined();
});

it("lets the person override the theme and reset back to it", () => {
  const theme = { ...matrix, interface: { contrast: 0.9, translucency: 0.3, density: "compact" as const } };
  const store = createInterfaceStore(memory());
  expect(effectiveInterface(theme, store.getSnapshot())).toEqual({
    contrast: 0.9,
    translucency: 0.3,
    density: "compact",
  });
  store.set({ contrast: 1.3, density: "comfortable" });
  expect(effectiveInterface(theme, store.getSnapshot())).toMatchObject({ contrast: 1.3, density: "comfortable" });
  store.reset("contrast");
  expect(effectiveInterface(theme, store.getSnapshot()).contrast).toBe(0.9);
  expect(effectiveInterface(matrix, store.getSnapshot())).toEqual({
    contrast: 1,
    translucency: 0,
    density: "comfortable",
  });
});

it("names copies with ids that stay valid and unique", () => {
  expect(themeSlug("Résumé Night!!")).toBe("resume-night");
  expect(themeSlug("☕")).toBe("theme");
  expect(uniqueThemeId("Ocean", new Set(["ocean", "ocean-2"]))).toBe("ocean-3");
  expect(uniqueThemeId("x".repeat(80), new Set(["x".repeat(64)]))).toHaveLength(64);
  expect(copyName("A".repeat(40))).toHaveLength(40);
  const copy = copyTheme(matrix, "Matrix copy", [matrix]);
  expect(copy).toMatchObject({ id: "matrix-copy", name: "Matrix copy", light: matrix.light });
});
