import type { ComponentMeta } from "../meta";

export const resizeHandleMeta = {
  component: "ResizeHandle",
  whenNotToUse: [
    {
      when: "The size has only a few sensible values (compact or comfortable)",
      why: "Dragging is for continuous sizes; fixed choices belong in a setting.",
      instead: "a Density setting in Settings → Appearance",
    },
  ],
  allowedClasses: ["shell-*"],
  allowedStyles: [],
  example:
    '<ResizeHandle label="Resize sidebar" value={width} min={200} max={420} onPreview={preview} onCommit={setWidth} onReset={reset} /> — for a pane on the right of the handle, pass side="end": dragging left grows it and the ARIA value stays the pane width.',
} satisfies ComponentMeta;
