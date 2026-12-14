import { defaultDesktopPreferences } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { createSimulatedClient, type WorldStorage } from "./index.ts";

const memory = (): WorldStorage => {
  let raw: string | null = null;
  return {
    read: () => raw,
    write: (value) => {
      raw = value;
    },
  };
};

it("keeps the wallpaper, icon positions and folders across renderer restarts", () => {
  const desktopStorage = memory();
  const storage = memory();
  const client = createSimulatedClient({ storage, desktopStorage });
  const patch = {
    wallpaper: { kind: "photo", url: "data:image/webp;base64,UkI=" },
    icons: [{ id: "app:notes", cell: { column: 2, row: 3 }, folderId: "folder:work" }],
    folders: [{ id: "folder:work", name: "Work", addedAt: 123 }],
  } as const;
  expect(
    client.dispatch({
      type: "updateDesktopPreferences",
      patch: { ...patch, icons: [...patch.icons], folders: [...patch.folders] },
    }),
  ).toEqual({ ok: true });
  expect(createSimulatedClient({ storage, desktopStorage }).snapshot().desktop).toMatchObject(patch);
  expect(client.dispatch({ type: "undoDesktopPreferences" })).toEqual({ ok: true });
  expect(createSimulatedClient({ storage, desktopStorage }).snapshot().desktop).toEqual(defaultDesktopPreferences);
});

it("rejects unsafe photo URLs and keeps the previous wallpaper if storage rejects the write", () => {
  const desktopStorage: WorldStorage = {
    read: () => null,
    write: () => {
      throw new DOMException("Full", "QuotaExceededError");
    },
  };
  const client = createSimulatedClient({ desktopStorage, storage: null });
  expect(
    client.dispatch({
      type: "updateDesktopPreferences",
      patch: { wallpaper: { kind: "photo", url: "https://example.com/photo.webp" } },
    }),
  ).toEqual({ ok: false, error: "invalid" });
  expect(
    client.dispatch({
      type: "updateDesktopPreferences",
      patch: { wallpaper: { kind: "bundled", name: "matrix-dusk.webp" } },
    }),
  ).toEqual({ ok: false, error: "limit" });
  expect(client.snapshot().desktop).toEqual(defaultDesktopPreferences);
});
