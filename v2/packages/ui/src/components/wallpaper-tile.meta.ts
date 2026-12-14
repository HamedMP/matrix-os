import type { ComponentMeta } from "../meta";

export const wallpaperTileMeta = {
  component: "WallpaperTile",
  whenNotToUse: [
    {
      when: "The image is content rather than a choice",
      why: "Wallpaper tiles are selectable preview buttons.",
      instead: "an image with an appropriate alt label",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<WallpaperTile label="Dawn" url={dawn} selected={selected} onClick={applyDawn} />',
} satisfies ComponentMeta;
