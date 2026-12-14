import { z } from "zod";

export const bundledWallpapers = [
  "matrix-dawn.webp",
  "matrix-dusk.webp",
  "matrix-night.webp",
  "moraine-lake.jpg",
  "macos-light.svg",
  "xp-bliss.jpg",
  "win11-bloom.jpg",
] as const;

export const maxWallpaperPhotoBytes = 10 * 1024 * 1024;
export const maxWallpaperDataLength = 1_200_000;
export const wallpaperPhotoChannel = "desktop:choose-wallpaper-photo";

export type WallpaperPhoto =
  | { readonly status: "chosen"; readonly bytes: Uint8Array }
  | { readonly status: "cancelled" }
  | { readonly status: "invalid" }
  | { readonly status: "failed" };

export const wallpaperImageType = (bytes: Uint8Array) => {
  const startsAt = (offset: number, header: readonly number[]) =>
    header.every((value, index) => bytes[offset + index] === value);
  if (startsAt(0, [137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (startsAt(0, [255, 216, 255])) return "image/jpeg";
  if (startsAt(0, [82, 73, 70, 70]) && startsAt(8, [87, 69, 66, 80])) return "image/webp";
  return null;
};

export const DesktopWallpaper = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("calm") }),
  z.object({ kind: z.literal("bundled"), name: z.enum(bundledWallpapers) }),
  z.object({
    kind: z.literal("photo"),
    url: z
      .string()
      .max(maxWallpaperDataLength)
      .regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/),
  }),
]);
export type DesktopWallpaper = z.infer<typeof DesktopWallpaper>;

export const DesktopSortKey = z.enum(["name", "kind", "dateAdded", "dateOpened"]);
export type DesktopSortKey = z.infer<typeof DesktopSortKey>;

export const DesktopIconSize = z.enum(["small", "medium", "large"]);
export type DesktopIconSize = z.infer<typeof DesktopIconSize>;

const iconId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/);
export const DesktopItemName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127));
export const DesktopCell = z.object({
  column: z.number().int().min(0).max(255),
  row: z.number().int().min(0).max(255),
});
export type DesktopCell = z.infer<typeof DesktopCell>;

const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const icon = z.object({
  id: iconId,
  cell: DesktopCell.optional(),
  name: DesktopItemName.optional(),
  addedAt: timestamp.optional(),
  openedAt: timestamp.optional(),
  folderId: iconId.optional(),
  trashed: z.boolean().optional(),
});

const folder = z.object({ id: iconId, name: DesktopItemName, addedAt: timestamp, openedAt: timestamp.optional() });
const folders = folder
  .array()
  .max(64)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length);
const icons = icon
  .array()
  .max(192)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length);

export const DesktopPreferences = z.object({
  wallpaper: DesktopWallpaper,
  icons,
  folders,
  sortBy: DesktopSortKey.nullable(),
  iconSize: DesktopIconSize,
  showIcons: z.boolean(),
});
export type DesktopPreferences = z.infer<typeof DesktopPreferences>;

export const defaultDesktopPreferences: DesktopPreferences = {
  wallpaper: { kind: "calm" },
  icons: [],
  folders: [],
  sortBy: null,
  iconSize: "medium",
  showIcons: true,
};

export const DesktopPreferencesCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("updateDesktopPreferences"), patch: DesktopPreferences.partial() }),
  z.object({ type: z.literal("undoDesktopPreferences") }),
]);
export type DesktopPreferencesCommand = z.input<typeof DesktopPreferencesCommand>;
