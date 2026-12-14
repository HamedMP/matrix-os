import type { ComponentMeta } from "../meta";

export const fileGalleryMeta = {
  component: "FileGallery",
  whenNotToUse: [
    {
      when: "Hundreds of files people scan by name",
      why: "Gallery cards render a live preview each; a long folder reads faster as a list.",
      instead: "<FileList>",
    },
    {
      when: "Showing one file in full",
      why: "Cards are small previews; a single file gets the preview pane or an editor.",
      instead: "the preview pane or Quick Look",
    },
  ],
  limits: { maxLabelChars: 255 },
  aliases: ["FileCard", "gallery view", "preview cards"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileGallery label="Files in docs" tabIndex={0} onKeyDown={onKey}><FileCard id={id} path={entry.path} kind="Markdown" name="README.md" selected={false} onSelect={select} onOpen={open}><Preview /></FileCard></FileGallery>',
} satisfies ComponentMeta;
