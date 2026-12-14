import type { ComponentMeta } from "../meta";

export const checkeredImageMeta = {
  component: "CheckeredImage",
  whenNotToUse: [
    {
      when: "Icons, avatars or decorative pictures",
      why: "The checkerboard marks transparency in a file someone is inspecting.",
      instead: "a plain <img> or <AppIcon>",
    },
  ],
  aliases: ["image viewer", "transparent image"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<CheckeredImage src={url} alt="orzo.webp" fit="contain" onLoad={measure} />',
} satisfies ComponentMeta;
