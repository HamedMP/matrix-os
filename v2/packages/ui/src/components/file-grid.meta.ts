import type { ComponentMeta } from "../meta";

export const fileGridMeta = {
  component: "FileGrid",
  whenNotToUse: [
    {
      when: "Files people compare by size or date",
      why: "Tiles show only a name and a picture; columns of metadata need a list.",
      instead: "<FileList>",
    },
    {
      when: "Apps or Spaces on the Desktop",
      why: "Desktop icons sit on the wallpaper and open with one click.",
      instead: "<DesktopIcon> or <AppTile>",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["FileTile", "icon view", "Finder icon view"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileGrid label="Files in docs" tabIndex={0} onKeyDown={onKey}><FileTile id={id} icon={<Folder />} name="docs" selected={false} onSelect={select} onOpen={open} /></FileGrid>',
} satisfies ComponentMeta;
