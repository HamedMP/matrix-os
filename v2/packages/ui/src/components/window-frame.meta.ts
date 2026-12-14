import type { ComponentMeta } from "../meta";

export const windowFrameMeta = {
  component: "WindowFrame",
  whenNotToUse: [
    {
      when: "A modal question or a short form that blocks the rest of the screen",
      why: "Windows are movable, minimisable and stay open next to others; a blocking task needs focus held and a scrim.",
      instead: "<Dialog>",
    },
    {
      when: "A panel inside the Studio workspace",
      why: "WindowFrame positions itself absolutely on the Desktop surface and owns its own z-order; inside Studio it would float over the layout.",
      instead: "<Card> or a pane in the workspace",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["app window", "desktop window"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<WindowFrame title={app.name} subtitle="Main computer" icon={<AppIcon name="notes" />} focused={focused} zoomed={w.maximized} x={x} y={y} width={width} height={height} layer={layer} onClose={close} onMinimize={minimize} onZoom={zoom} onFocus={focus} header={dragHandlers}>{content}</WindowFrame>',
} satisfies ComponentMeta;
