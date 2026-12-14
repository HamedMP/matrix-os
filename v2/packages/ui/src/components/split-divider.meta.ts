import type { ComponentMeta } from "../meta";

export const splitDividerMeta = {
  component: "SplitDivider",
  whenNotToUse: [
    {
      when: "Resizing the sidebar or a side column against the window edge",
      why: "The divider works in fractions of a split; edge columns are sized in pixels and remembered per window.",
      instead: "<ResizeHandle>",
    },
  ],
  aliases: ["pane splitter", "split handle"],
  allowedClasses: [],
  allowedStyles: ["left", "top", "width", "height"],
  example:
    '<SplitDivider label="Resize panes" direction="right" ratio={0.5} span={1} min={0.1} max={0.9} style={{ left: "50%", top: 0, height: "100%" }} onPreview={preview} onCommit={commit} />',
} satisfies ComponentMeta;
