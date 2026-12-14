import { beforeAll, expect, it, vi } from "vite-plus/test";

import type * as ViewState from "./view-state";

const storage = new Map<string, string>([
  [
    "mos.files.view",
    JSON.stringify({ view: "icons", preview: true, previewWidth: 300, sort: { key: "name", direction: "ascending" } }),
  ],
]);
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});

let state: typeof ViewState;

beforeAll(async () => {
  state = await import("./view-state");
});

const prefs = () => JSON.parse(storage.get("mos.files.view") ?? "{}");

it("reads preferences saved before per-folder views existed", () => {
  state.toggleHidden();
  expect(prefs()).toMatchObject({ view: "icons", previewWidth: 300, hidden: true, autosave: false, views: {} });
  expect(state.layoutFor(prefs(), "~/anything")).toBe("icons");
  state.toggleHidden();
});

it("remembers the view per folder and uses the last choice elsewhere", () => {
  state.setFilesLayout("~/photos", "gallery");
  state.setFilesLayout("~/code", "columns");
  expect(state.layoutFor(prefs(), "~/photos")).toBe("gallery");
  expect(state.layoutFor(prefs(), "~/code")).toBe("columns");
  expect(state.layoutFor(prefs(), "~/new")).toBe("columns");
});

it("keeps at most the newest folder views", () => {
  for (let index = 0; index < state.folderViewLimit + 10; index++) state.setFilesLayout(`~/f${index}`, "list");
  const views = Object.keys(prefs().views);
  expect(views).toHaveLength(state.folderViewLimit);
  expect(views).not.toContain("~/photos");
  expect(views).toContain(`~/f${state.folderViewLimit + 9}`);
});

it("clamps pane widths to their limits", () => {
  state.setEditorWidth(10);
  state.setPreviewWidth(99_999);
  expect(prefs().editorWidth).toBe(state.editorWidthLimits.min);
  expect(prefs().previewWidth).toBe(state.previewWidthLimits.max);
});

it("remembers sort and grouping per folder, bounded, and uses the last choice elsewhere", () => {
  state.setSort("~/Downloads", { key: "modified", direction: "descending" });
  state.setGroup("~/Downloads", "date");
  state.setSort("~/code", { key: "name", direction: "ascending" });
  expect(state.arrangementFor(prefs(), "~/Downloads")).toEqual({
    sort: { key: "modified", direction: "descending" },
    group: "date",
  });
  expect(state.arrangementFor(prefs(), "~/code")).toEqual({
    sort: { key: "name", direction: "ascending" },
    group: "date",
  });
  for (let index = 0; index < state.folderViewLimit + 5; index++) state.setGroup(`~/g${index}`, "kind");
  expect(Object.keys(prefs().arrangements)).toHaveLength(state.folderViewLimit);
  expect(prefs().arrangements["~/Downloads"]).toBeUndefined();
});
