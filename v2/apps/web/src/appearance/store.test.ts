import { colors } from "@mos/ui/tokens";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { matrix } from "./presets";
import { createThemeStore, type ThemeStorage } from "./store";

const custom = {
  ...matrix,
  id: "ink",
  name: "Ink",
  light: { foreground: "#123" },
  dark: { foreground: "#def" },
  interface: { contrast: 1, translucency: 0, density: "compact" },
} as const;

function memory(): ThemeStorage {
  let contents: string | null = null;
  return {
    read: () => contents,
    write: (value) => {
      contents = value;
    },
  };
}

it("restores selection, updates a saved theme and falls back on removal", () => {
  const storage = memory();
  const first = createThemeStore(storage);
  first.save(custom);
  first.select(custom.id);
  const reopened = createThemeStore(storage);
  expect(reopened.current()).toEqual(custom);
  const renamed = { ...custom, name: "Ink wash" };
  reopened.save(renamed);
  expect(reopened.current()).toEqual(renamed);
  expect(reopened.getSnapshot().userThemes).toEqual([renamed]);
  reopened.remove(custom.id);
  expect(createThemeStore(storage).current()).toEqual(matrix);
});

it("never saves invalid themes, shadows a preset, or publishes a failed write", () => {
  const write = vi.fn(() => {
    throw new Error("Quota exceeded");
  });
  const store = createThemeStore({ read: () => null, write });
  const listener = vi.fn();
  store.subscribe(listener);
  expect(() => store.save(matrix)).toThrow();
  expect(() => store.save({ ...custom, light: { card: "invalid" } })).toThrow();
  expect(() => store.select("missing")).toThrow();
  expect(write).not.toHaveBeenCalled();
  expect(() => store.select("iris")).toThrow();
  expect(listener).not.toHaveBeenCalled();
  expect(store.current()).toEqual(matrix);
});

it("falls back safely when storage is corrupt or unavailable", () => {
  const storage = memory();
  storage.write("{");
  expect(createThemeStore(storage).current()).toEqual(matrix);
  storage.write(JSON.stringify({ selectedId: custom.id, userThemes: [{ ...custom, dark: { chrome: "url(x)" } }] }));
  expect(createThemeStore(storage).current()).toEqual(matrix);
  expect(
    createThemeStore({
      ...storage,
      read: () => {
        throw new Error("Blocked");
      },
    }).current(),
  ).toEqual(matrix);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("applies the saved palette before render and follows both system and explicit changes", async () => {
  const values = new Map<string, string>();
  const styles = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const classes = new Set<string>();
  const root = {
    dataset,
    style: { setProperty: (key: string, value: string) => styles.set(key, value) },
    classList: {
      toggle: (name: string, enabled: boolean) => (enabled ? classes.add(name) : classes.delete(name)),
      contains: (name: string) => classes.has(name),
    },
  };
  let onChange: () => void = () => {
    throw new Error("Missing subscription");
  };
  const media = {
    matches: false,
    addEventListener: (_event: string, listener: () => void) => {
      onChange = listener;
    },
  };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
    matchMedia: () => media,
  });
  const { localThemeStorage } = await import("./store");
  const saved = createThemeStore(localThemeStorage);
  saved.save(custom);
  saved.select(custom.id);
  const { followTheme, setThemePreference } = await import("../theme");
  const { themeStore } = await import("./apply");
  followTheme();
  expect(styles.get("--foreground")).toBe(custom.light.foreground);
  expect(dataset.density).toBe("compact");
  media.matches = true;
  onChange();
  expect(styles.get("--foreground")).toBe(custom.dark.foreground);
  setThemePreference("light");
  expect(styles.get("--foreground")).toBe(custom.light.foreground);
  themeStore.select("matrix");
  expect(styles.get("--foreground")).toBe(colors.light.foreground);
  expect(dataset.density).toBe("comfortable");
});
