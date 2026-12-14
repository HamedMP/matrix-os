import type { ComponentMeta } from "../meta";

export const imageThumbMeta = {
  component: "ImageThumb",
  whenNotToUse: [
    {
      when: "Showing a file of any type in a list or grid",
      why: "The thumb shows one image cropped to a square; files need their kind, name and size.",
      instead: "<FileGrid> or <FileList>",
    },
    {
      when: "Viewing an image at full size",
      why: "The thumb is 64 or 112 px and only opens the image.",
      instead: "<QuickLook>",
    },
  ],
  aliases: ["image attachment", "attachment thumbnail"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ImageThumb name="screenshot.png" src={url} state="loading" onRemove={() => remove(id)} /> — size="lg" in a sent message; pass onOpen to open it.',
} satisfies ComponentMeta;
