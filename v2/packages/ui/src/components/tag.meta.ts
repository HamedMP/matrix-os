import type { ComponentMeta } from "../meta";

export const tagMeta = {
  component: "Tag",
  whenNotToUse: [
    {
      when: "Showing the state of an agent or computer",
      why: "Tags are neutral labels for a kind or origin (Theme, Mod, Built-in); state has its own colours.",
      instead: "<StatusPill> or <StatusDot>",
    },
    {
      when: "Something the person can click or remove",
      why: "A tag is plain text on a tint; it has no hover, focus or close button.",
      instead: '<Button variant="ghost">',
    },
  ],
  limits: { maxLabelChars: 12 },
  aliases: ["label", "kind badge"],
  allowedClasses: [],
  allowedStyles: [],
  example: "<Tag>Theme</Tag>",
} satisfies ComponentMeta;
