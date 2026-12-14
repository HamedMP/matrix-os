import { FilePath } from "@mos/contracts";
import { beforeAll, expect, it, vi } from "vite-plus/test";

import type * as Places from "../keyboard/places";
import type * as Drafts from "./drafts";

const storage = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});

let places: typeof Places;
let drafts: typeof Drafts;

beforeAll(async () => {
  places = await import("../keyboard/places");
  drafts = await import("./drafts");
});

const base = { text: "# Notes", version: { size: 7, mtimeMs: 1 } };

it("keeps an edit as a draft only while it differs from the saved text", () => {
  drafts.editDraft("~/a.md", "# Notes!", base);
  expect(drafts.isDirty("~/a.md")).toBe(true);
  expect(drafts.draftOf("~/a.md")?.base).toBe(base);
  drafts.editDraft("~/a.md", "# Notes", base);
  expect(drafts.isDirty("~/a.md")).toBe(false);
  expect(drafts.draftOf("~/a.md")).toBeUndefined();
});

it("blocks closing a file tab with unsaved changes until they are discarded", () => {
  const path = FilePath.parse("~/b.md");
  const file = { kind: "file", path } as const;
  const blocked = vi.fn();
  const stop = places.onCloseBlocked(blocked);
  places.openPlace({ kind: "files" });
  places.openPlace(file);
  drafts.editDraft(path, "changed", base);

  expect(places.closePlace(places.placeKey(file))).toBeUndefined();
  expect(places.isPlaceOpen(places.placeKey(file))).toBe(true);
  expect(blocked).toHaveBeenCalledWith(file);

  drafts.clearDraft(path);
  expect(places.closePlace(places.placeKey(file))).toEqual({ kind: "files" });
  expect(places.isPlaceOpen(places.placeKey(file))).toBe(false);
  stop();
});

it("lets a forced close through and closes clean tabs without asking", () => {
  const dirty = { kind: "file", path: FilePath.parse("~/c.md") } as const;
  const clean = { kind: "file", path: FilePath.parse("~/d.md") } as const;
  places.openPlace(dirty);
  places.openPlace(clean);
  drafts.editDraft(dirty.path, "changed", base);

  places.closePlace(places.placeKey(clean));
  expect(places.isPlaceOpen(places.placeKey(clean))).toBe(false);
  places.closePlace(places.placeKey(dirty), true);
  expect(places.isPlaceOpen(places.placeKey(dirty))).toBe(false);
  drafts.clearDraft(dirty.path);
});

it("caps the number of drafts kept in memory", () => {
  for (let index = 0; index < drafts.draftLimit + 5; index++) drafts.editDraft(`~/n${index}.md`, "x", base);
  expect(drafts.draftOf("~/n0.md")).toBeUndefined();
  expect(drafts.draftOf(`~/n${drafts.draftLimit + 4}.md`)?.text).toBe("x");
});
