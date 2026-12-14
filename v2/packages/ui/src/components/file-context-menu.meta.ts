import type { ComponentMeta } from "../meta";

export const fileContextMenuMeta = {
  component: "FileContextMenu",
  whenNotToUse: [
    {
      when: "A right-click menu on a sidebar row, project or Space",
      why: "This menu wraps a whole file listing, groups its actions and shows file shortcuts.",
      instead: "<ContextMenu>",
    },
    {
      when: "The only way to reach a file action",
      why: "Right-click is hidden; every action also needs a shortcut or a visible control.",
      instead: "a toolbar button or shortcut plus the same action here",
    },
  ],
  limits: { maxLabelChars: 28 },
  aliases: ["Finder right-click menu", "file actions menu"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileContextMenu onTarget={pickRowUnderPointer} groups={[[{ id: "rename", label: "Rename…", icon: <Pencil />, shortcut: "↵", onSelect: rename }], [{ id: "trash", label: "Move to Trash", icon: <Trash2 />, shortcut: "⌘⌫", tone: "danger", onSelect: ask }]]}><FileList … /></FileContextMenu>',
} satisfies ComponentMeta;
