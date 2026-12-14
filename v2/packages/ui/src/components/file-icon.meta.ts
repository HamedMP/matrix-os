import type { ComponentMeta } from "../meta";

export const fileIconMeta = {
  component: "FileIcon",
  whenNotToUse: [
    {
      when: "An icon for an action or a place in the sidebar (Home, Downloads, Trash)",
      why: "File icons say what a file is; actions and places use the line icon set.",
      instead: "a lucide icon",
    },
    {
      when: "A preview of the file's contents",
      why: "The icon is a kind badge; thumbnails show the actual pixels.",
      instead: "<CheckeredImage> or a thumbnail in <FileTile>",
    },
  ],
  limits: { maxLabelChars: 4 },
  aliases: ["file type icon", "document icon", "folder icon", "mime icon"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileIcon kind="code" label="TS" /> — sized by its container (16 px in rows, 48–64 px in icon view). Colours come from the file-* tokens; pass label only where the icon is 32 px or larger. Drawn in-house for Matrix (no third-party artwork).',
} satisfies ComponentMeta;
